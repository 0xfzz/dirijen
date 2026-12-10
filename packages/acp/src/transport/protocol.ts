/**
 * ACP wire vocabulary: the types the spec declares and the PURE functions that
 * translate between ACP frames and our contract.
 *
 * Nothing here touches a process or a clock, so every mapper is unit-testable with
 * a literal. The transport (`../transport.ts`) is the only place that does I/O.
 */
import {
  type Attachment,
  type AttentionOption,
  type AttentionOutcome,
  type AttentionRequestDraft,
  type Command,
  type McpServerSpec,
  type Model,
  type PermissionMode,
  type PlanStep,
  toAttentionOptionKind,
} from '@dirijen/core/adapter';
import { obj } from '@dirijen/exec';

export { type CompactionMarker, compactionEvents, eventsFromUpdate } from './updates.ts';
export { obj as asRecord };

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

/** Map a `session/request_permission` frame onto our attention draft. */
export function draftFromPermissionRequest(
  params: unknown,
  fields?: AcpPermissionFields,
): {
  draft: AttentionRequestDraft;
  nativeOptions: Array<{ optionId: string; kind: string }>;
} {
  const record = obj(params) ?? {};
  const toolCall = obj(record.toolCall) ?? {};

  const rawOptions = Array.isArray(record.options) ? record.options : [];
  const optionRecords = rawOptions.map(obj).filter((o): o is Record<string, unknown> => o !== undefined);
  const options: AttentionOption[] = optionRecords.map((option, index) => {
    const kind = String(option.kind ?? 'other');
    return {
      id: String(option.optionId ?? option.id ?? `opt_${index}`),
      label: String(option.name ?? option.optionId ?? `option ${index}`),
      kind: toAttentionOptionKind(kind),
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
    nativeOptions: optionRecords.map((o) => ({
      optionId: String(o.optionId ?? ''),
      kind: String(o.kind ?? ''),
    })),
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
    case 'answers':
    case 'submitted':
      // Form/question answers are not a permission choice; never turn them into an allow.
      return { optionId: refuse() };
    default: {
      // A new outcome variant fails the build here, and fails closed at runtime.
      const unhandled: never = outcome;
      void unhandled;
      return { optionId: refuse() };
    }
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
    const record = obj(element);
    if (!record) continue;
    if (record.type !== undefined && record.type !== 'command') continue;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name || /\s/.test(name)) continue;
    const input = obj(record.input);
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
  const raw = record.entries ?? record.steps ?? obj(record.plan)?.entries;
  const list = Array.isArray(raw) ? raw : [];
  const steps: PlanStep[] = [];
  for (const element of list) {
    const entry = obj(element);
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

export interface NegotiatedCapabilities {
  loadSession: boolean;
  canResume: boolean;
  canClose: boolean;
  promptImage: boolean;
  mcpHttp: boolean;
  mcpSse: boolean;
}

export function negotiatedCapabilities(initResult: unknown): NegotiatedCapabilities {
  const caps = obj(obj(initResult)?.agentCapabilities) ?? {};
  const prompt = obj(caps.promptCapabilities) ?? {};
  const mcp = obj(caps.mcpCapabilities) ?? {};
  const session = obj(caps.sessionCapabilities) ?? {};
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
  const list = obj(raw)?.availableModes;
  if (!Array.isArray(list)) return [];
  const out: PermissionMode[] = [];
  for (const element of list) {
    const record = obj(element);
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
