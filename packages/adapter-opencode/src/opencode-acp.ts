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
import { type AcpAdapterSpec, compactionEvents, defineAcpAdapter } from '@dirijen/acp';
import type { AgentAdapter, AgentEvent, CoreCtx } from '@dirijen/core/adapter';
import { get, obj, str } from '@dirijen/exec';
import { listOpencodeCommands, OPENCODE_PROBE_AUTH, opencodeModels } from './opencode.ts';
import { readOpencodeHistory } from './opencode-history.ts';
import { listOpencodeMcpServers } from './opencode-mcp.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';

/**
 * Agents that don't report ACP's `compaction_update` (and opencode for child
 * sessions) put the lifecycle in vendor metadata on a session info frame.
 */
function compactionFromMarker(update: Record<string, unknown>): AgentEvent[] | null {
  const meta = obj(update._meta);
  const marker = meta ? obj(meta['opencode/compaction']) : undefined;
  if (!marker) return null;
  return compactionEvents(marker);
}

function modelConfigOption(result: unknown): unknown {
  const options = get(result, 'configOptions');
  if (!Array.isArray(options)) return undefined;
  return options.find((opt) => get(opt, 'id') === 'model' || get(opt, 'category') === 'model');
}

export const opencodeAcpSpec: AcpAdapterSpec = {
  id: 'opencode',
  name: 'OpenCode',
  homepage: 'https://opencode.ai',
  tier: 'T0',

  probe: {
    binary: 'opencode',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: OPENCODE_PROBE_AUTH,
  },

  capabilities: { streaming: true, resume: true, login: true },

  // `opencode acp` always runs over stdio directly and rejects `--standalone`.
  argv: ['opencode', 'acp'],

  // ACP has no session/compact method: a `/compact` prompt is how opencode asks
  // its own server to summarise the session. It reports the result back as a
  // compaction_update, which the ACP transport folds into a transcript divider.
  compact: { prompt: '/compact', marker: compactionFromMarker },

  attention: {
    structured: true,
    kinds: ['permission'],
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

  // The agent's own mode ids are sent as they are: `build`, `plan`, and the agents it lists.
  modes: {
    set: {
      method: 'session/set_mode',
      params: ({ session, mode }) => ({ sessionId: session, modeId: mode }),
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
        const list = get(modelConfigOption(result), 'options');
        return Array.isArray(list) ? list : undefined;
      },
      id: (element) => str(get(element, 'value')),
      name: (element) => str(get(element, 'name')),
      current: (result) => str(get(modelConfigOption(result), 'currentValue')),
    },
    // v2 moved model selection onto ACP Config Options (`session/set_model` is Method not found).
    set: {
      method: 'session/set_config_option',
      params: ({ session, model }) => ({ sessionId: session, configId: 'model', value: model }),
    },
  },

  auth: {
    allowed: ['api-key', 'oauth-personal', 'cloud'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },

  login: { argv: ['opencode', 'auth', 'login'] },

  // Its own sessions via `opencode acp` `session/list` (`opencode db` was removed
  // in v2), and history via `opencode session export`.
  nativeSessions: listOpencodeSessions,
  nativeHistory: readOpencodeHistory,
  mcpServers: listOpencodeMcpServers,
  listCommands: listOpencodeCommands,
};

/**
 * The `opencode` adapter over ACP: runs and long-lived sessions, with live model and
 * mode changes and permission asks. Pass a context to share the runtime's logging or fakes.
 */
export const createOpencodeAdapter = (deps: { ctx?: CoreCtx } = {}): AgentAdapter =>
  defineAcpAdapter(opencodeAcpSpec, deps);
