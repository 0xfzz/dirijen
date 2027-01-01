/**
 * OpenCode over ACP (`opencode acp`): the wrapper's long-lived path.
 *
 * Verified against `opencode 2.4.3`, live, in one process:
 *
 *   1. Sessions: `session/new`, `session/resume`, and `session/fork` work over ACP;
 *      `openSession` keeps the process across turns.
 *   2. Model: v2 removed `session/set_model` in favor of `session/set_config_option`
 *      (`{ sessionId, configId: 'model', value }`). Handshake `configOptions` lists
 *      the available models and `currentValue`; `opencode models` supplies the list
 *      before a session opens.
 *   3. Mode: `session/set_mode { sessionId, modeId }` answers `{}` (`build`, `plan`,
 *      and configured agents). An unknown mode is refused with -32602.
 *   4. Permission: `session/request_permission` arrives with `once`, `always`, and
 *      `reject` options and `rawInput.command` / `locations[0].path`.
 *   5. Interrupt: `session/cancel` is honoured cleanly without killing the process.
 *
 * Fixtures: test/fixtures/acp-opencode-session.ndjson (two turns, with the permission ask).
 *
 * Why ACP and not the exec spec for sessions: `opencode run` is one process per turn, so
 * it cannot keep a session, steer, or change a model without a restart. `opencode acp`
 * is the same harness over a protocol that can. The exec spec (`opencodeSpec`) stays for
 * one-shot runs.
 */

import {
  type AcpAdapterSpec,
  acpModelConfigOption,
  acpModelConfigSetParams,
  acpModeSetParams,
  compactionEvents,
  defineAcpAdapter,
  eventsFromUpdate,
  type SubagentFrame,
  textsFromAcpUpdate,
} from '@dirijen/acp';
import { get, obj, str, withModelWindows } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, AgentAdapter, AgentEvent, AttentionRequestDraft } from '@dirijen/protocol/adapter';
import { readOpencodeModelWindows } from './opencode-model-windows.ts';

/**
 * Default process-liveness probe for callers using the static spec directly.
 * Adapter instances bind `ctx.process.isAlive` instead of this default.
 */
export const isProcessAlive = (pid: number, ctx?: AdapterCtx): boolean =>
  (ctx ?? createCtx({ quiet: true })).process.isAlive(pid);

import { OPENCODE_AUTH, OPENCODE_USAGE_PROFILE, opencodeDescriptor } from './descriptor.ts';
import { listOpencodeCommands, OPENCODE_PROBE_AUTH, opencodeModels } from './opencode.ts';
import { readOpencodeHistory } from './opencode-history.ts';
import { createOpencodeIntegrationMethods, listOpencodeMcpServers } from './opencode-mcp.ts';
import { normalizeOpencodeEvent, withOpencodeNormalization } from './opencode-normalize.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';
import { opencodeTools } from './opencode-tools.ts';

/**
 * Agents that don't report ACP's `compaction_update` (and opencode for child
 * sessions) put the lifecycle in vendor metadata on a session info frame.
 */
function compactionFromMarker(update: Record<string, unknown>): AgentEvent[] | null {
  const meta = obj(update['_meta']);
  const marker = meta ? obj(meta['opencode/compaction']) : undefined;
  if (!marker) return null;
  return compactionEvents(marker);
}

/**
 * opencode's child-session channel: `opencode/session/child_update`.
 *
 * opencode runs subagents as CHILD sessions. It reports them on its own
 * notification method, opted into with
 * `initialize.clientCapabilities._meta['opencode/child-session-updates']` — the
 * agent advertises the same key in `agentCapabilities._meta`. A frame is the
 * child's id plus either a `status` lifecycle or a nested `session/update` that
 * carries the child's own text and tool calls (its tool ids are already prefixed
 * with the child session, so they never collide with the main thread's).
 */
export function opencodeChildFrame(params: unknown): SubagentFrame | null {
  const frame = obj(params);
  const agentId = str(frame?.['childSessionId']);
  if (!frame || !agentId) return null;
  const title = str(frame['title']);

  if (frame['type'] === 'status') {
    const status = str(frame['status']);
    if (status === 'completed' || status === 'failed' || status === 'interrupted') {
      return {
        agentId,
        events: [
          {
            type: 'subagent.finished',
            agentId,
            status: status === 'completed' ? 'ok' : status === 'interrupted' ? 'cancelled' : 'failed',
          },
        ],
      };
    }
    // Only `created` opens the lifetime. `running` (and any status we do not
    // know) is progress, not another start: mapping every non-terminal frame
    // to `subagent.started` stacked a duplicate block per heartbeat.
    if (status !== 'created') return { agentId, events: [] };
    return { agentId, events: [{ type: 'subagent.started', agentId, ...(title ? { title } : {}) }] };
  }

  if (frame['type'] !== 'update') return null;
  const update = obj(frame['update']);
  if (!update) return null;
  return {
    agentId,
    // The nested update is an ordinary `session/update`, so it goes through the
    // same handlers and vendor markers as a main-thread frame. The transport
    // stamps `agentId` onto the events that carry one.
    events: eventsFromUpdate(update, childSessionMarker, undefined, opencodeTools).map(
      normalizeOpencodeEvent,
    ),
  };
}

/** Both vendor markers, for a child frame: compaction first, then retry, then background. */
function childSessionMarker(update: Record<string, unknown>): AgentEvent[] | null {
  return compactionFromMarker(update) ?? retryFromMarker(update) ?? backgroundFromMarker(update);
}

/**
 * opencode's retry notice: `session_info_update._meta['opencode/retry']`.
 *
 * A provider that fails transiently is retried by opencode itself, and while it
 * waits it sends nothing else — so without this a stalled turn looks identical to
 * a dead one. The same frame with a `null` marker clears the notice.
 */
function retryFromMarker(update: Record<string, unknown>): AgentEvent[] | null {
  const meta = obj(update['_meta']);
  if (!meta || !('opencode/retry' in meta)) return null;
  const retry = obj(meta['opencode/retry']);
  if (!retry) return [];
  const error = obj(retry['error']);
  return [
    {
      type: 'retry',
      attempt: typeof retry['attempt'] === 'number' ? retry['attempt'] : 1,
      reason: str(error?.['message']) ?? str(error?.['type']) ?? 'the request failed',
      willRetry: true,
    },
  ];
}

/**
 * opencode's form ask: `elicitation/create` carrying a JSON Schema the client fills.
 *
 * This is the harness's own `question` tool: it BLOCKS the turn until the values
 * come back, and when no client can show a form the harness cancels the tool and
 * tells the model to guess instead (`The question couldn't be shown to the user in
 * this client…`) — which is what a run looked like before this channel existed.
 *
 * The reply is a flat `{ field: value }` record, exactly the shape a `submitted`
 * outcome holds, so the answer needs no reshaping on the way out.
 */
/**
 * opencode's backgrounded shell (verified live, `opencode acp` 2.4.3).
 *
 * A shell call that runs with `background: true` (or outlives its timeout)
 * completes with metadata `{status: 'running', shellID, pid}` and content text
 * "Command moved to the background (shell ID: …)". When the command finishes,
 * opencode feeds `<background-result>` internally as a synthetic message and
 * resumes the agent — emitting NO structured finish frame over ACP.
 *
 * `backgroundFromMarker` still recognises a chunk starting
 * "Background command completed|failed|finished|exited" when present, and
 * `opencodeTaskPid` + `isProcessAlive` let the ACP transport close shells
 * whose OS process has already exited (including shells that finished before
 * `session/prompt` replied) instead of holding the turn open for 30 minutes.
 */
export function opencodeTaskPid(update: Record<string, unknown>): { taskId: string; pid: number } | null {
  if (str(update['sessionUpdate']) !== 'tool_call_update' || str(update['status']) !== 'completed') {
    return null;
  }
  if (update['kind'] !== undefined && update['kind'] !== 'execute') return null;
  const meta = obj(obj(update['rawOutput'])?.['metadata']);
  if (str(meta?.['status']) !== 'running') return null;
  const taskId = str(meta?.['shellID']);
  const pid = meta?.['pid'];
  if (!taskId || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  return { taskId, pid };
}

export function backgroundFromMarker(update: Record<string, unknown>): AgentEvent[] | null {
  // `str()` (typeof-guarded), never `String(...)`: hostile wire values like
  // `{toString: false}` throw on coercion in some engines.
  const kind = str(update['sessionUpdate']);
  if (kind === 'tool_call_update' && str(update['status']) === 'completed') {
    if (update['kind'] !== undefined && update['kind'] !== 'execute') return null;
    const meta = obj(obj(update['rawOutput'])?.['metadata']);
    if (
      meta !== undefined &&
      ((meta['status'] !== undefined && meta['status'] !== 'running') || typeof meta['exit'] === 'number')
    ) {
      return null;
    }
    const texts = textsFromAcpUpdate(update);
    const joined = texts.join('\n');
    const shellIdFromMeta = str(meta?.['status']) === 'running' ? str(meta?.['shellID']) : undefined;
    const shellId = shellIdFromMeta ?? /shell ID:\s*([A-Za-z0-9_-]+)/.exec(joined)?.[1];
    if (shellId !== undefined && (shellIdFromMeta !== undefined || /moved to the background/i.test(joined))) {
      const title = str(update['title']);
      return [{ type: 'task.started', taskId: shellId, kind: 'shell', ...(title ? { title } : {}) }];
    }
    return null;
  }
  if (kind === 'agent_message_chunk' || kind === 'user_message_chunk') {
    const text = textsFromAcpUpdate(update).join('').trim();
    const match = /^Background command (completed|failed|finished|exited)\b/.exec(text);
    if (!match) return null;
    return [{ type: 'task.finished', taskId: '', status: match[1] === 'failed' ? 'failed' : 'ok' }];
  }
  return null;
}

function opencodeFormAsk(params: unknown): AttentionRequestDraft | null {
  const record = obj(params);
  const schema = obj(record?.['requestedSchema']);
  const properties = obj(schema?.['properties']);
  if (!record || !schema || !properties) return null;

  const required = Array.isArray(schema['required'])
    ? schema['required'].filter((key): key is string => typeof key === 'string')
    : [];

  return {
    kind: 'form',
    title: str(record['message']) ?? 'The agent needs a form',
    // The agent's schema, with its choice arms read as `enum` — see `choiceAsEnum`.
    schema: {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(properties).map(([key, field]) => [key, choiceAsEnum(field)]),
      ),
      required,
    },
    behaviour: 'blocking',
    canDefer: false,
    native: params,
  };
}

/**
 * A choice field written as `oneOf`/`anyOf` of `{ const }` arms (the MCP shape),
 * restated as `enum` of those consts — the vocabulary the client's form renders.
 *
 * A partial conversion would silently drop choices, so an arm without a string
 * `const` leaves the field exactly as the agent sent it.
 */
function choiceAsEnum(field: unknown): unknown {
  const record = obj(field);
  if (record?.['type'] !== 'string') return field;
  const arms = ['oneOf', 'anyOf']
    .map((key) => record[key])
    .find((arm): arm is unknown[] => Array.isArray(arm) && arm.length > 0);
  if (!arms) return field;
  const values = arms.flatMap((arm) => {
    const value = str(obj(arm)?.['const']);
    return value === undefined ? [] : [value];
  });
  return values.length === arms.length ? { ...record, enum: values } : field;
}

export const opencodeAcpSpec: AcpAdapterSpec = {
  id: opencodeDescriptor.id,
  name: opencodeDescriptor.name,
  homepage: opencodeDescriptor.homepage,
  tier: 'T0',
  usageProfile: OPENCODE_USAGE_PROFILE,

  probe: {
    binary: opencodeDescriptor.binary,
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: OPENCODE_PROBE_AUTH,
  },

  // `effort`/`config`: opencode advertises an `effort` config option
  // (category `thought_level`: low/medium/high/xhigh/max/default) whose
  // levels are per-model variants, and accepts `session/set_config_option`
  // for it (verified live, `opencode acp` 2.x). A model without variants
  // advertises no thought option, and the level is then left unapplied.
  capabilities: { streaming: true, resume: true, login: true, effort: true, config: true },

  // `opencode acp` always runs over stdio directly and rejects `--standalone`.
  argv: [opencodeDescriptor.binary, ...opencodeDescriptor.acpArgs],

  tools: opencodeTools,

  // ACP has no session/compact method: a `/compact` prompt is how opencode asks
  // its own server to summarise the session. It reports the result back as a
  // compaction_update, which the ACP transport folds into a transcript divider.
  // opencode emits a `usage_update` when the compaction call starts carrying the
  // PRE-compaction context size; hold it so it cannot be mistaken for a fresh
  // post-compaction reading (a post-outcome frame is still emitted normally).
  compact: { prompt: '/compact', marker: compactionFromMarker, holdPromptUsage: true },

  // opencode's own `session/update` vocabulary beyond ACP's: a provider retry is
  // a `session_info_update` whose only payload is vendor metadata, and a shell
  // moved to the background is a completed tool call still running.
  markers: [retryFromMarker, backgroundFromMarker],
  // opencode acp 2.4.3 never emits a structured finish frame when a background
  // shell completes; track its reported PID so finished shells close promptly.
  taskLiveness: { pidFromUpdate: opencodeTaskPid, isAlive: isProcessAlive },

  // Subagents run as child sessions on a channel of their own. Announcing it is
  // what makes them visible AND what keeps a turn open while they work: opencode
  // answers the parent's `session/prompt` as soon as the parent's own execution
  // ends, which is exactly the moment a turn used to look finished mid-run.
  clientMeta: { 'opencode/child-session-updates': true },
  subagents: { method: 'opencode/session/child_update', frame: opencodeChildFrame },

  // A form ask is a REQUEST, so the capability has to be announced for opencode to
  // send one at all; without it the harness cancels its own question tool.
  elicitations: { capabilities: { form: {} }, ask: opencodeFormAsk },

  attention: {
    structured: true,
    // `form` is a real kind here now: the client fills the schema and submits values.
    kinds: ['permission', 'form'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
    // The request's human-facing fields, in opencode's vocabulary (verified against the fixture).
    permission: {
      detail: (toolCall) => str(get(toolCall, 'title')),
      command: (toolCall) => str(get(toolCall, 'rawInput', 'command')),
      path: (toolCall) => str(get(toolCall, 'locations', 0, 'path')),
    },
  },

  // The agent's own mode ids are `build`, `plan`, and any configured agents.
  // Map canonical Dirijen modes onto them so `bypass` activates `build` cleanly
  // while the runtime auto-approves `permission` asks.
  permissions: {
    modes: {
      ask: 'build',
      'accept-edits': 'build',
      plan: 'plan',
      bypass: 'build',
    },
  },
  modeLaunchArgs: {
    bypass: {
      args: [],
      name: 'Bypass',
      detail: 'Auto-approve all tool permission requests.',
    },
  },
  modes: {
    set: {
      method: 'session/set_mode',
      params: (vars) => acpModeSetParams(vars),
    },
  },

  fork: {
    method: 'session/fork',
    params: ({ session, cwd }) => ({ sessionId: session, cwd }),
  },

  models: {
    list: opencodeModels,
    session: {
      list: (result) => {
        const list = get(acpModelConfigOption(result), 'options');
        return Array.isArray(list) ? list : undefined;
      },
      id: (element) => str(get(element, 'value')),
      name: (element) => str(get(element, 'name')),
      current: (result) => str(get(acpModelConfigOption(result), 'currentValue')),
    },
    // v2 moved model selection onto ACP Config Options (`session/set_model` is Method not found).
    set: {
      method: 'session/set_config_option',
      params: (vars) => acpModelConfigSetParams(vars),
    },
  },

  auth: OPENCODE_AUTH,

  login: { argv: [opencodeDescriptor.binary, ...opencodeDescriptor.loginArgs] },

  // Its own sessions via `opencode acp` `session/list` (`opencode db` was removed
  // in v2), and history via `opencode session export`.
  nativeSessions: listOpencodeSessions,
  nativeHistory: readOpencodeHistory,
  mcpServers: listOpencodeMcpServers,
  ...createOpencodeIntegrationMethods(),
  listCommands: listOpencodeCommands,
};

/**
 * The `opencode` adapter over ACP: runs and long-lived sessions, with live model and
 * mode changes and permission asks. Pass a context to share the runtime's logging or fakes.
 */
export function bindOpencodeAcpSpec(
  spec: AcpAdapterSpec,
  ctx: AdapterCtx,
  opts: { binary?: string } = {},
): AcpAdapterSpec {
  const binary = opts.binary ?? spec.argv[0] ?? opencodeDescriptor.binary;
  return {
    ...spec,
    nativeSessions: (listOpts) => listOpencodeSessions({ ...listOpts, binary, ctx }),
    nativeHistory: (historyOpts) => readOpencodeHistory({ ...historyOpts, binary, ctx }),
    mcpServers: (mcpOpts) => listOpencodeMcpServers({ ...mcpOpts, ctx }),
    listCommands: (cmdOpts) => listOpencodeCommands({ ...cmdOpts, ctx }),
    ...createOpencodeIntegrationMethods(ctx),
    ...(spec.taskLiveness
      ? {
          taskLiveness: {
            ...spec.taskLiveness,
            isAlive: (pid) => ctx.process.isAlive(pid),
          },
        }
      : {}),
  };
}

export const createOpencodeAdapter = (deps: { ctx?: AdapterCtx } = {}): AgentAdapter => {
  const ctx = deps.ctx ?? createCtx({ quiet: true });
  const adapter = withOpencodeNormalization(
    defineAcpAdapter(bindOpencodeAcpSpec(opencodeAcpSpec, ctx), { ctx }),
  );
  return withModelWindows(adapter, (env) => readOpencodeModelWindows(ctx, opencodeDescriptor.binary, env));
};
