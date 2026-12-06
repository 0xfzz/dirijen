/**
 * ACP wire vocabulary: the types the spec declares and the PURE functions that
 * translate between ACP frames and our contract.
 *
 * Nothing here touches a process or a clock, so every mapper is unit-testable with
 * a literal. The transport (`../acp.ts`) is the only place that does I/O.
 */
import {
  type AgentEvent,
  type Attachment,
  type AttentionOption,
  type AttentionOptionKind,
  type AttentionOutcome,
  type AttentionRequestDraft,
  type Command,
  type McpServerSpec,
  type Model,
  type PermissionMode,
  type PlanStep,
  TOOL_KINDS,
  type ToolKind,
  type ToolLocation,
  type ToolStatus,
} from '@dirijen/core/adapter';

export interface AcpModels {
  fromHandshake?: (result: unknown) => { available: Model[]; current?: string };
  set?: { method: string; params: (vars: { session: string; model: string }) => unknown };
}

/**
 * Normalized mode hooks — the same shape as `AcpModels`, for the same reason.
 *
 * ACP is migrating session modes to Config Options, but `session/set_mode` is
 * what an agent answers today, so that is what we speak. One declared method,
 * re-sent every turn: our transport starts a fresh process per turn, and an agent
 * in a new process is back on its default mode.
 */
export interface AcpModes {
  set?: { method: string; params: (vars: { session: string; mode: string }) => unknown };
}

/** The normalized question hook: one raw update in, one draft (or null) out. */
export interface AcpQuestion {
  map: (update: unknown) => AttentionRequestDraft | null;
}

/** Where a permission request's human-facing fields live, in the harness's vocabulary. */
export interface AcpPermissionFields {
  detail?: (toolCall: Record<string, unknown>) => string | undefined;
  command?: (toolCall: Record<string, unknown>) => string | undefined;
  path?: (toolCall: Record<string, unknown>) => string | undefined;
}

/** The protocol version we speak. `initialize` echoes it back. */
export const ACP_PROTOCOL_VERSION = 1;

export interface RpcMessage {
  jsonrpc: '2.0';
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** ACP option kinds map onto ours; anything else is `other`. */
const OPTION_KIND: Record<string, AttentionOptionKind> = {
  allow_once: 'allow_once',
  allow_always: 'allow_always',
  reject_once: 'reject_once',
  reject_always: 'reject_always',
};

export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Map a `session/request_permission` frame onto our attention draft. */
export function draftFromPermissionRequest(
  params: unknown,
  fields?: AcpPermissionFields,
): {
  draft: Record<string, unknown>;
  nativeOptions: Array<{ optionId: string; kind: string }>;
} {
  const record = asRecord(params) ?? {};
  const toolCall = asRecord(record.toolCall) ?? {};

  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const options: AttentionOption[] = rawOptions
    .map(asRecord)
    .filter((o): o is Record<string, unknown> => o !== undefined)
    .map((option, index) => {
      const kind = String(option.kind ?? 'other');
      return {
        id: String(option.optionId ?? option.id ?? `opt_${index}`),
        label: String(option.name ?? option.optionId ?? `option ${index}`),
        kind: OPTION_KIND[kind] ?? 'other',
        severity: kind.startsWith('reject') ? 'dangerous' : 'normal',
      };
    });

  const title =
    typeof toolCall.title === 'string' && toolCall.title
      ? toolCall.title
      : typeof toolCall.name === 'string'
        ? String(toolCall.name)
        : 'The agent needs permission';

  // The harness's own vocabulary is supplied by its spec (`attention.permission`);
  // the transport only knows the ACP envelope.
  const detail = fields?.detail?.(toolCall);
  const command = fields?.command?.(toolCall);
  const pathValue = fields?.path?.(toolCall);

  return {
    draft: {
      kind: 'permission',
      title,
      // `detail` carries what a human needs to judge, not just the tool name.
      detail:
        detail ??
        (typeof toolCall.kind === 'string'
          ? `tool: ${String(toolCall.name ?? '')} (${toolCall.kind})`
          : undefined),
      options: options.length > 0 ? options : undefined,
      canDefer: false,
      meta: {
        tool: typeof toolCall.name === 'string' ? toolCall.name : undefined,
        command,
        path: pathValue,
      },
    },
    nativeOptions: rawOptions
      .map(asRecord)
      .filter((o): o is Record<string, unknown> => o !== undefined)
      .map((o) => ({ optionId: String(o.optionId ?? ''), kind: String(o.kind ?? '') })),
  };
}

/**
 * Choose the ACP option that expresses our outcome.
 *
 * The inverse of `draftFromPermissionRequest`: our vocabulary is intent, the
 * harness's is a concrete option id, and only this layer knows both.
 */
export function optionForOutcome(
  outcome: AttentionOutcome,
  nativeOptions: Array<{ optionId: string; kind: string }>,
): { optionId: string } {
  const pick = (...kinds: string[]): string | undefined =>
    nativeOptions.find((option) => kinds.includes(option.kind))?.optionId;

  const first = nativeOptions[0]?.optionId;
  const last = nativeOptions[nativeOptions.length - 1]?.optionId;
  // "No" is the reject option; falling back to the LAST option matches ACP's
  // convention of putting the deny option last.
  const refuse = (): string => pick('reject_once', 'reject_always') ?? last ?? 'deny';

  switch (outcome.type) {
    case 'selected':
      // The UI already chose a native option; pass it through untouched.
      return { optionId: outcome.optionId };
    case 'approved':
      return { optionId: pick('allow_once', 'allow_always') ?? first ?? 'allow' };
    case 'rejected':
    case 'timed_out':
    case 'cancelled':
      return { optionId: refuse() };
    case 'deferred':
      // ACP has no defer. "Ask me next time" for a once-option is a refusal now,
      // and we say so rather than pretending we deferred.
      return { optionId: refuse() };
    default:
      return { optionId: first ?? 'deny' };
  }
}

const VALID_TOOL_KINDS = new Set<string>(TOOL_KINDS);

function toolKindFrom(raw: unknown): ToolKind | undefined {
  return typeof raw === 'string' && VALID_TOOL_KINDS.has(raw) ? (raw as ToolKind) : undefined;
}

function toolLocationsFrom(raw: unknown): ToolLocation[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: ToolLocation[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const path = typeof rec.path === 'string' ? rec.path : undefined;
    if (!path) continue;
    const line = typeof rec.line === 'number' && Number.isFinite(rec.line) ? rec.line : undefined;
    out.push(line !== undefined ? { path, line } : { path });
  }
  return out.length > 0 ? out : undefined;
}

function isEmptyPlainObject(value: unknown): boolean {
  const rec = asRecord(value);
  return rec !== undefined && Object.keys(rec).length === 0;
}

function toolInputFrom(record: Record<string, unknown>): unknown {
  const raw = record.rawInput ?? record.args;
  if (raw === undefined) return undefined;
  // OpenCode ACP sends `{}` on initial pending/final frames before/after real input arrives.
  return isEmptyPlainObject(raw) ? undefined : raw;
}

function toolResultFrom(record: Record<string, unknown>): unknown {
  const rawOutput = record.rawOutput;
  const content = record.content;
  const hasStructuredDiff = Array.isArray(content) && content.some((item) => asRecord(item)?.type === 'diff');

  if (rawOutput === undefined || (isEmptyPlainObject(rawOutput) && content !== undefined)) {
    return content;
  }
  if (hasStructuredDiff) {
    const outRec = asRecord(rawOutput);
    if (outRec && outRec.content === undefined) {
      return { ...outRec, content };
    }
    if (!outRec) return content;
  }
  return rawOutput;
}

function terminalToolStatus(status: string): ToolStatus | undefined {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled' || status === 'canceled' || status === 'declined' || status === 'rejected') {
    return 'declined';
  }
  return undefined;
}

/** Map one `session/update` onto normalized events. */
export function eventsFromUpdate(update: unknown): AgentEvent[] {
  const record = asRecord(update);
  if (!record) return [];
  const kind = String(record.sessionUpdate ?? '');

  switch (kind) {
    case 'agent_message_chunk': {
      const content = asRecord(record.content);
      if (content?.type === 'text' && typeof content.text === 'string') {
        return [{ type: 'text.delta', text: content.text }];
      }
      return [{ type: 'raw', transport: 'acp', payload: record }];
    }
    case 'agent_thought_chunk': {
      const content = asRecord(record.content);
      if (content?.type === 'text' && typeof content.text === 'string') {
        return [{ type: 'thinking.delta', text: content.text }];
      }
      return [{ type: 'raw', transport: 'acp', payload: record }];
    }
    case 'tool_call': {
      const id = String(record.toolCallId ?? '');
      const title = typeof record.title === 'string' && record.title !== '' ? record.title : undefined;
      const name = typeof record.name === 'string' && record.name !== '' ? record.name : (title ?? 'tool');
      const input = toolInputFrom(record);
      const kind = toolKindFrom(record.kind);
      const locations = toolLocationsFrom(record.locations);
      return [
        {
          type: 'tool.call',
          id,
          name,
          ...(input !== undefined ? { input } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(kind !== undefined ? { kind } : {}),
          ...(locations !== undefined ? { locations } : {}),
        },
      ];
    }
    case 'tool_call_update': {
      const id = String(record.toolCallId ?? '');
      const status = String(record.status ?? '');
      const title = typeof record.title === 'string' && record.title !== '' ? record.title : undefined;
      const explicitName = typeof record.name === 'string' && record.name !== '' ? record.name : undefined;
      const input = toolInputFrom(record);
      const kind = toolKindFrom(record.kind);
      const locations = toolLocationsFrom(record.locations);
      const resolvedStatus = terminalToolStatus(status);

      // Non-terminal updates (`pending`, `in_progress`) often carry the real input,
      // locations, kind, or title after an empty initial `tool_call` frame.
      if (resolvedStatus === undefined) {
        if (
          explicitName === undefined &&
          title === undefined &&
          input === undefined &&
          kind === undefined &&
          locations === undefined
        ) {
          return [];
        }
        return [
          {
            type: 'tool.call',
            id,
            name: explicitName ?? title ?? 'tool',
            ...(input !== undefined ? { input } : {}),
            ...(title !== undefined ? { title } : {}),
            ...(kind !== undefined ? { kind } : {}),
            ...(locations !== undefined ? { locations } : {}),
          },
        ];
      }

      const result = toolResultFrom(record);
      return [
        {
          type: 'tool.result',
          id,
          status: resolvedStatus,
          ...(result !== undefined ? { result } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(explicitName !== undefined ? { name: explicitName } : {}),
          ...(input !== undefined ? { input } : {}),
          ...(kind !== undefined ? { kind } : {}),
          ...(locations !== undefined ? { locations } : {}),
        },
      ];
    }
    case 'usage_update': {
      // ACP's `usage_update` IS the window reading: `used` tokens inside a `size`
      // window, sent as the turn progresses. It used to fall through to `raw` on
      // the grounds that it is "context-window usage, not token billing" — true
      // when `Usage` carried billing fields only. `Usage` now names
      // contextTokens/contextWindow, so this is precisely what it is.
      const used = typeof record.used === 'number' ? record.used : undefined;
      const size = typeof record.size === 'number' ? record.size : undefined;
      if (used === undefined && size === undefined) {
        return [{ type: 'raw', transport: 'acp', payload: record }];
      }
      return [
        {
          type: 'usage',
          ...(used === undefined ? {} : { contextTokens: used }),
          ...(size === undefined ? {} : { contextWindow: size }),
        },
      ];
    }
    case 'available_commands_update':
      return [{ type: 'commands', commands: commandsFromAcp(record.availableCommands) }];
    case 'plan_update':
      return [{ type: 'plan', ...planFromAcp(record) }];
    case 'plan_removed':
      // The `plan` event can describe an empty plan, but it has no way to express
      // a plan being gone rather than empty. Inventing a wrong type would be
      // worse than keeping the frame (ch. 8 §8.3.1).
      return [{ type: 'raw', transport: 'acp', payload: record }];
    case 'session_info_update': {
      const title = typeof record.title === 'string' && record.title ? record.title : undefined;
      // A frame carrying only a timestamp tells us nothing a consumer can show.
      return title ? [{ type: 'session.info', title }] : [];
    }
    default:
      return [{ type: 'raw', transport: 'acp', payload: record }];
  }
}

/**
 * ACP `availableCommands` -> our catalogue.
 *
 * Drops what cannot be invoked: ACP reserves non-`command` types for future
 * variants and a client MUST NOT present them as slash commands, and a name with
 * whitespace could never be parsed out of a prompt.
 */
export function commandsFromAcp(raw: unknown): Command[] {
  if (!Array.isArray(raw)) return [];
  const out: Command[] = [];
  for (const element of raw) {
    const record = asRecord(element);
    if (!record) continue;
    if (record.type !== undefined && record.type !== 'command') continue;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name || /\s/.test(name)) continue;
    const input = asRecord(record.input);
    const hint = input && typeof input.hint === 'string' ? input.hint : undefined;
    out.push({
      name,
      description: typeof record.description === 'string' ? record.description : '',
      ...(hint ? { input: { hint } } : {}),
    });
  }
  return out;
}

/** ACP `plan_update` -> the step list core renders. */
export function planFromAcp(record: Record<string, unknown>): {
  id?: string;
  steps: PlanStep[];
  title?: string;
} {
  const raw = record.entries ?? record.steps ?? asRecord(record.plan)?.entries;
  const list = Array.isArray(raw) ? raw : [];
  const steps: PlanStep[] = [];
  for (const element of list) {
    const entry = asRecord(element);
    if (!entry) continue;
    const title =
      typeof entry.content === 'string' ? entry.content : typeof entry.title === 'string' ? entry.title : '';
    if (!title) continue;
    const status = entry.status;
    steps.push({
      ...(typeof entry.id === 'string' ? { id: entry.id } : {}),
      title,
      ...(status === 'pending' || status === 'in_progress' || status === 'completed' ? { status } : {}),
    });
  }
  return {
    ...(typeof record.planId === 'string' ? { id: record.planId } : {}),
    ...(typeof record.title === 'string' ? { title: record.title } : {}),
    steps,
  };
}

/** Our MCP servers -> ACP's `mcpServers` array. */
export function mcpServersToAcp(servers: McpServerSpec[] | undefined): unknown[] {
  if (!servers || servers.length === 0) return [];
  return servers.map((server) =>
    server.transport === 'stdio'
      ? {
          type: 'stdio',
          name: server.name,
          command: server.command ?? '',
          args: server.args ?? [],
          env: server.env ?? [],
        }
      : { type: server.transport, name: server.name, url: server.url ?? '', headers: [] },
  );
}

/**
 * One user turn as ACP content blocks.
 *
 * Text is ALWAYS first, so a harness that only reads the first block still sees
 * the prompt. An attachment becomes a `resource_link` — the agent opens the file
 * itself — because we hold a URI, not bytes, and inventing an inline block from a
 * path we never read would be a guess. A `data:` URL that really does carry an
 * image inline is the one case we can hand over as an image block.
 */
export function promptContentFrom(text: string, attachments: Attachment[] | undefined): unknown[] {
  const blocks: unknown[] = [{ type: 'text', text }];
  for (const attachment of attachments ?? []) {
    const data = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(attachment.uri);
    if (data && data[2] === ';base64') {
      const mimeType = attachment.mediaType ?? data[1] ?? 'application/octet-stream';
      if (mimeType.startsWith('image/')) {
        blocks.push({ type: 'image', data: data[3] ?? '', mimeType });
        continue;
      }
    }
    blocks.push({
      type: 'resource_link',
      uri: attachment.uri,
      ...(attachment.name ? { name: attachment.name } : {}),
      ...(attachment.mediaType ? { mimeType: attachment.mediaType } : {}),
    });
  }
  return blocks;
}

/** How long a cancelled turn may take to unwind before the tree is stopped. */

export interface NegotiatedCapabilities {
  loadSession: boolean;
  canResume: boolean;
  canClose: boolean;
  promptImage: boolean;
  mcpHttp: boolean;
  mcpSse: boolean;
}

export function negotiatedCapabilities(initResult: unknown): NegotiatedCapabilities {
  const caps = asRecord(asRecord(initResult)?.agentCapabilities) ?? {};
  const prompt = asRecord(caps.promptCapabilities) ?? {};
  const mcp = asRecord(caps.mcpCapabilities) ?? {};
  const session = asRecord(caps.sessionCapabilities) ?? {};
  return {
    loadSession: caps.loadSession === true,
    canResume: session.resume !== undefined && session.resume !== null,
    canClose: session.close !== undefined && session.close !== null,
    promptImage: prompt.image === true,
    mcpHttp: mcp.http === true,
    mcpSse: mcp.sse === true,
  };
}

/** ACP `modes.availableModes` -> our `PermissionMode[]`, in the agent's vocabulary. */
export function modesFromSession(raw: unknown): PermissionMode[] {
  const list = asRecord(raw)?.availableModes;
  if (!Array.isArray(list)) return [];
  const out: PermissionMode[] = [];
  for (const element of list) {
    const record = asRecord(element);
    if (!record) continue;
    const id = typeof record.id === 'string' ? record.id : '';
    if (!id) continue;
    out.push({
      id,
      name: typeof record.name === 'string' ? record.name : id,
      ...(typeof record.description === 'string' ? { detail: record.description } : {}),
    });
  }
  return out;
}
