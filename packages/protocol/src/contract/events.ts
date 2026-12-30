/**
 * The frozen event types (ch. 8 §8.3.1).
 *
 * An adapter MUST emit only these, and MUST use `raw` for anything it cannot
 * map. Adding a variant is a *minor* contract bump; consumers switch exhaustively
 * with a `never` default, so an unhandled variant fails the build.
 *
 * Naming: `<noun>.<past-participle>` (ch. 7 §8.14).
 *
 * Minor additions follow one bar: a consumer that ignores the new variant still
 * sees a correct conversation. `commands`, `session.info` and the baseline
 * additions below (tool progress, diffs, subagents, compaction, notices, retries,
 * rate limits) all meet it. Anything that cannot meet it is not an event.
 */

import type { AdapterSource, PermissionMode, ProbeResult } from './adapter.ts';
import type { AttentionOutcome, AttentionRequest } from './attention.ts';
import type { Command } from './commands.ts';
import type { McpServerStatus } from './mcp.ts';
import type {
  CompactionStatus,
  FileChangeKind,
  NoticeLevel,
  TaskCompletionStatus,
  TaskKind,
} from './primitives.ts';
import type { RecallAppliedEvent, RecallSkippedEvent } from './recall.ts';
import type { HarnessState } from './state.ts';
import type { ToolActivityInput } from './tool.ts';

export interface PlanStep {
  id?: string;
  title: string;
  status?: 'pending' | 'in_progress' | 'completed';
  detail?: string;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  /** Input tokens served from the prompt cache instead of recomputed. */
  cachedInputTokens?: number;
  /** Input tokens written into the prompt cache on this request or turn. */
  cacheWriteTokens?: number;
  /** Tokens spent reasoning rather than answering visibly, when the harness separates them out. */
  reasoningTokens?: number;
  costUsd?: number;
  /** Tokens currently in the context window, when the harness reports them. */
  contextTokens?: number;
  /** The context window size, when the harness reports it. */
  contextWindow?: number;
}

/**
 * One rolling billing/quota window (a short window of hours, a weekly cap, a
 * monthly allowance, …), as the provider reports it.
 *
 * `limitType` is the provider's own label for the window, kept verbatim so a
 * client can show it without knowing any provider's vocabulary;
 * `windowSeconds` is the same fact as a duration, so a client can sort and
 * label windows ("5h", "7d", "30d") without parsing labels back.
 *
 * `resetsAt` is epoch milliseconds. `usedPercent` is 0–100.
 */
export interface QuotaWindow {
  status: 'allowed' | 'warning' | 'rejected';
  limitType?: string;
  windowSeconds?: number;
  usedPercent?: number;
  resetsAt?: number;
  /**
   * The window does not currently apply (another window governs right now).
   * Its percent, if any, is not a measurement and clients must not draw it
   * as one; the window is still reported, so a dormant window stays
   * distinguishable from one that was never reported at all.
   */
  disabled?: boolean;
}

/**
 * One thing a session can be configured with, beyond model and mode (ACP config options).
 *
 * The `thought` category is load-bearing beyond display: core derives the
 * session's thinking/effort state (`availableEfforts` / `activeEffort`) from
 * the thought option in this list, so a harness that drives its effort level
 * as a config option (the ACP shape) gets a first-class effort selection
 * without a second channel.
 */
export interface ConfigOption {
  id: string;
  name: string;
  category?: 'mode' | 'model' | 'thought' | 'speed' | 'other';
  type: 'select' | 'boolean' | 'text';
  current: string | boolean;
  /** For `select`: the values the harness accepts. */
  choices?: Array<{ value: string; name: string; detail?: string }>;
}

/**
 * What a tool does, in the protocol's vocabulary (ACP `ToolKind`, the same
 * words a client needs to pick an icon or a renderer without knowing the
 * harness's tool names).
 */
export type ToolKind =
  | 'read'
  | 'edit'
  | 'delete'
  | 'move'
  | 'search'
  | 'execute'
  | 'think'
  | 'fetch'
  | 'other';

export const TOOL_KINDS = [
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'other',
] as const satisfies readonly ToolKind[];

/** A file or line a tool call touches, so a client can link to it. */
export interface ToolLocation {
  path: string;
  line?: number;
}

export type ToolStatus = 'ok' | 'failed' | 'declined';

export type AgentEvent =
  /** Exactly once, first, with a non-empty sessionId (ch. 8 §8.3.1). */
  | {
      type: 'session.started';
      sessionId: string;
      cwd?: string;
      /** The model the harness says it is ACTUALLY on, when it says. */
      model?: string;
      /** Models the harness offered in its handshake, when it does. */
      availableModels?: Array<{ id: string; name?: string }>;
      /**
       * The autonomy modes the harness itself offers, in ITS vocabulary.
       *
       * A harness that reports these at session setup is the only honest source:
       * an id we invented (`ask`, `bypass`) is not one an agent will accept, so a
       * mode change must be translated into one of these, never sent raw.
       */
      modes?: { current?: string; available: PermissionMode[] };
      native?: unknown;
    }
  /** `turnId` is the harness's own id for the turn, when it has one. */
  | { type: 'turn.started'; turnId?: string }
  /**
   * Append-only text, NOT a whole message per event. `agentId` names the subagent
   * that produced it, when it was not the main agent.
   */
  | { type: 'text.delta'; text: string; agentId?: string }
  | { type: 'thinking.delta'; text: string; agentId?: string }
  | {
      type: 'tool.call';
      id: string;
      name: string;
      input?: unknown;
      title?: string;
      kind?: ToolKind;
      locations?: ToolLocation[];
      /** Normalized harness-neutral display details, merged field-wise across events. */
      activity?: ToolActivityInput;
      agentId?: string;
    }
  /** Streaming output for a call still in flight (a shell's stdout, a download). */
  | { type: 'tool.progress'; id: string; output: string; stream?: 'stdout' | 'stderr'; agentId?: string }
  | {
      type: 'tool.result';
      id: string;
      /** `declined` means the user or a policy refused the call before it ran. */
      status: ToolStatus;
      result?: unknown;
      title?: string;
      /**
       * Present when the harness reports a tool only once it has finished, so
       * there is no separate `tool.call` to carry these. Optional: an adapter that emits call-then-result leaves
       * them off. See ch. 2 §2.4.
       */
      name?: string;
      input?: unknown;
      kind?: ToolKind;
      locations?: ToolLocation[];
      activity?: ToolActivityInput;
      agentId?: string;
    }
  /**
   * A change to a file, per tool call. `unified` is a unified diff when the
   * harness supplies one; a client that wants a per-turn aggregate sums these by
   * `turnId` (core stamps it on every agent item).
   */
  | {
      type: 'diff';
      /** The tool call that made the change, when known. */
      toolId?: string;
      path: string;
      change?: FileChangeKind;
      unified?: string;
      agentId?: string;
    }
  /** A subagent (a child agent working for the main one) started, linked to the tool call that spawned it. */
  | { type: 'subagent.started'; agentId: string; parentToolId?: string; title?: string }
  | { type: 'subagent.finished'; agentId: string; status: TaskCompletionStatus }
  | {
      type: 'plan';
      /**
       * A harness may identify a plan by id, and replace or remove it as a
       * whole. The id is preserved so a consumer can
       * treat re-sent steps as an update rather than a new plan. Absent for a
       * harness that prints a plan once and never revises it.
       */
      id?: string;
      steps: PlanStep[];
      title?: string;
    }
  /**
   * The session's command catalogue, in full.
   *
   * A REPLACEMENT list, never a delta, and an empty
   * array means "this harness has no commands now". Emitted at session setup and
   * again whenever the set changes.
   */
  | { type: 'commands'; commands: Command[] }
  /** Session metadata changed — a title the harness chose, not one we assigned. */
  | { type: 'session.info'; sessionId?: string; title?: string }
  /**
   * The session's configuration options, in full: a REPLACEMENT list, like
   * `commands`. Emitted at session setup and whenever one changes.
   */
  | { type: 'config'; options: ConfigOption[] }
  /** MCP server connection statuses observed by the harness for this session. */
  | { type: 'mcp.servers'; servers: McpServerStatus[] }
  /** Follow-up prompts the harness proposes (a replacement list). */
  | { type: 'suggestions'; items: string[] }
  /** A background task (a long shell, a monitor, a background subagent) started. */
  | {
      type: 'task.started';
      taskId: string;
      title?: string;
      kind?: TaskKind;
      agentId?: string;
    }
  | { type: 'task.updated'; taskId: string; title?: string; output?: string }
  | { type: 'task.finished'; taskId: string; status: TaskCompletionStatus }
  /**
   * The context was compacted (summarised to free window space). `started` may be
   * followed by `completed` or `failed`; the token counts are when the harness has them.
   */
  | {
      type: 'compaction';
      status: CompactionStatus;
      tokensBefore?: number;
      tokensAfter?: number;
    }
  /**
   * THE attention event (ch. 9 §9.2).
   *
   * Ch. 8 freezes the name `permission.request`; ch. 9 generalises the payload to
   * all seven kinds. We keep the frozen name and widen the payload rather than
   * mint a second event — "ONE event, not seven methods". The name is
   * historical; the payload is the whole taxonomy.
   */
  | { type: 'permission.request'; request: AttentionRequest }
  | ({ type: 'usage' } & Usage)
  | { type: 'state'; state: HarnessState; reason?: string }
  /**
   * Exactly once per turn, with a stopReason.
   *
   * `structured` is the harness-validated object when the caller asked for an
   * output schema. It is the whole point of passing one — enforcing the shape and
   * then handing back only concatenated prose would drop the result — so it rides
   * here rather than being re-parsed from `text`.
   */
  | { type: 'turn.completed'; stopReason: string; usage?: Usage; structured?: unknown }
  /**
   * `fatal` ends the turn. A non-fatal error is a report only: the harness keeps
   * going, and a client shows it without treating the session as failed.
   */
  | {
      type: 'error';
      message: string;
      code?: string;
      fatal?: boolean;
      /**
       * Why it failed, in terms a client can act on: a usage limit wants a wait,
       * an auth failure wants a login, a transport failure wants a retry.
       */
      failureClass?: FailureClass;
    }
  /** Something the user should know that is not an error: a fallback, a deprecation, a setting. */
  | { type: 'notice'; level: NoticeLevel; message: string; code?: string }
  /**
   * The harness is retrying a failed request. `willRetry: false` means this was
   * the last attempt and the failure that follows is final.
   */
  | {
      type: 'retry';
      attempt: number;
      maxAttempts?: number;
      delayMs?: number;
      reason: string;
      willRetry: boolean;
    }
  /** Rate-limit state for ONE billing/quota window, as the provider reports it. */
  | ({ type: 'quota' } & QuotaWindow)
  /**
   * Anything unmappable. NEVER dropped, NEVER crashes the mapper. `transport`
   * names whichever channel produced it: `exec` for core's builder, or whatever
   * a wrapper calls its own protocol.
   */
  | { type: 'raw'; transport: string; payload: unknown };

export type FailureClass =
  | 'usage_limit'
  | 'rate_limit'
  | 'auth'
  | 'provider_error'
  | 'transport_error'
  | 'harness_crash'
  | 'unknown';

export type AgentEventType = AgentEvent['type'];

/** Every agent event type, as data — the conformance suite (C4) asserts against this. */
export const AGENT_EVENT_TYPES = [
  'session.started',
  'turn.started',
  'text.delta',
  'thinking.delta',
  'tool.call',
  'tool.progress',
  'tool.result',
  'diff',
  'subagent.started',
  'subagent.finished',
  'plan',
  'commands',
  'session.info',
  'config',
  'mcp.servers',
  'suggestions',
  'task.started',
  'task.updated',
  'task.finished',
  'compaction',
  'permission.request',
  'usage',
  'state',
  'turn.completed',
  'error',
  'notice',
  'retry',
  'quota',
  'raw',
] as const satisfies readonly AgentEventType[];

/** Agent events whose payload declares an `agentId` field. */
type EventWithAgentId<E> = E extends unknown ? ('agentId' extends keyof E ? E : never) : never;
export type AgentIdEvent = EventWithAgentId<AgentEvent>;
export type AgentIdEventType = AgentIdEvent['type'];

/** Event kinds that can carry a child agent's `agentId`, aligned with the union. */
export const AGENT_ID_EVENT_TYPES = [
  'text.delta',
  'thinking.delta',
  'tool.call',
  'tool.progress',
  'tool.result',
  'diff',
  'task.started',
  'subagent.started',
  'subagent.finished',
] as const satisfies readonly AgentIdEventType[];

const AGENT_ID_EVENT_TYPE_SET: ReadonlySet<string> = new Set(AGENT_ID_EVENT_TYPES);
/** True when `type` names an agent event whose payload can carry `agentId`. */
export function isAgentIdEventType(type: string): type is AgentIdEventType {
  return AGENT_ID_EVENT_TYPE_SET.has(type);
}
/** Narrow an event to the variants whose payload can carry `agentId`. */
export function carriesAgentId(event: AgentEvent): event is AgentIdEvent {
  return isAgentIdEventType(event.type);
}

/**
 * Things *we* know that no harness ever told us — chiefly the prompt, which is
 * the user's message in the transcript.
 *
 * Keeping these in the same ordered stream is what makes the transcript a pure
 * projection: replaying the log reproduces the conversation exactly (FR-9).
 */
export type RuntimeEvent =
  | {
      type: 'session.created';
      sessionId: string;
      adapterId: string;
      parentSessionId: string | null;
      cwd: string;
    }
  | { type: 'session.state'; sessionId: string; state: HarnessState }
  | { type: 'session.closed'; sessionId: string }
  /** `model`/`effort` are what the caller asked for this turn; absent = harness default. */
  | {
      type: 'prompt.submitted';
      sessionId: string;
      turnId: string;
      text: string;
      model?: string;
      effort?: string;
      /**
       * Opaque client-generated correlation id echoed from `PromptOpts` (see
       * `clientRequestId` there). Lets a client reconcile its optimistic local
       * echo against this authoritative event even when a server transform
       * (synthetic attachment text, reference digests, plugin rewrites) changed
       * the visible prompt text. Absent when the caller supplied none.
       */
      clientRequestId?: string;
    }
  /** A prompt was accepted while a turn was running, and waits its turn in the queue. */
  | {
      type: 'prompt.queued';
      sessionId: string;
      text: string;
      position: number;
      /** Echoed client correlation id, as on `prompt.submitted`. */
      clientRequestId?: string;
    }
  /** A queued prompt that will never run and is never replayed; `reason` is a human phrase. */
  | { type: 'prompt.dropped'; sessionId: string; text: string; reason: string; clientRequestId?: string }
  /** Text sent INTO a running turn (a steer). It is user input, so it is in the transcript. */
  | {
      type: 'steer.sent';
      sessionId: string;
      turnId: string;
      text: string;
      /** Echoed client correlation id, as on `prompt.submitted`. */
      clientRequestId?: string;
    }
  /**
   * The conversation was rolled back to just BEFORE `turnId`: that turn and every
   * later one leave the transcript. The log keeps them, so history is never
   * rewritten; the projection simply stops showing them.
   */
  | { type: 'session.rolledBack'; sessionId: string; turnId: string }
  /** The session's selected model changed; `null` = back to the harness default. */
  | { type: 'session.model'; sessionId: string; model: string | null }
  /** The session's autonomy mode changed (ch. 9 §9.6). */
  | { type: 'session.mode'; sessionId: string; permissionMode: string | null }
  /** The session's selected thinking/effort level changed; `null` = harness default. */
  | { type: 'session.effort'; sessionId: string; effort: string | null }
  /** The command catalogue was (re)advertised. Replayable: a reconnect needs it. */
  | { type: 'session.commands'; sessionId: string; commands: Command[] }
  /** MCP server statuses were discovered or updated for this session. */
  | { type: 'session.mcpServers'; sessionId: string; servers: McpServerStatus[] }
  /** A configuration option was set by the caller. */
  | { type: 'session.config'; sessionId: string; key: string; value: string | boolean }
  /** A session was deleted: its process ended and its record was removed (its log stays). */
  | { type: 'session.deleted'; sessionId: string }
  | {
      type: 'attention.answered';
      sessionId: string;
      requestId: string;
      outcome: AttentionOutcome;
      by: string;
    }
  | { type: 'attention.expired'; sessionId: string; requestId: string }
  /** A slow subscriber missed events; backfill with `history({ since })`. */
  | { type: 'stream.lagged'; fromSeq: number; toSeq: number; missed: number }
  /**
   * The adapter catalogue changed at runtime (hot install, hot reload, settings
   * update, or a `harness:provider` plugin). Carries no session: it is a
   * whole-runtime fact, which is why it is published with `sessionId: null`.
   */
  | { type: 'adapter.registered'; adapterId: string; source: AdapterSource }
  | { type: 'adapter.unregistered'; adapterId: string }
  | { type: 'adapter.probed'; adapterId: string; probe: ProbeResult }
  | RecallAppliedEvent
  | RecallSkippedEvent;

export type RuntimeEventType = RuntimeEvent['type'];

/**
 * One entry in the ordered stream. Everything carries `seq` and a `sessionId`,
 * so filtering is uniform across both kinds.
 */
export type StreamItem =
  | {
      stream: 'agent';
      seq: number;
      at: number;
      sessionId: string;
      adapterId: string;
      /** Lineage, recorded now and meaningful in v2 (ch. 7 §7.6). */
      parentSessionId: string | null;
      /**
       * The core turn this event belongs to (`turn_N`). Core stamps it, so a client
       * groups a turn's events without tracking when it started. Absent for an
       * event outside any turn (e.g. a compaction run on an idle session).
       */
      turnId?: string;
      event: AgentEvent;
    }
  | {
      stream: 'runtime';
      seq: number;
      at: number;
      sessionId: string | null;
      event: RuntimeEvent;
    };

/**
 * An agent event as consumers usually want it: flattened, with provenance.
 */
export type DirijenEvent = AgentEvent & {
  seq: number;
  at: number;
  sessionId: string;
  adapterId: string;
  parentSessionId: string | null;
  turnId?: string;
};

/** A streamed fragment of assistant text or thinking. */
export type DeltaStreamItem = Extract<StreamItem, { stream: 'agent' }> & {
  event: Extract<AgentEvent, { type: 'text.delta' | 'thinking.delta' }>;
};

export const isDeltaStreamItem = (item: StreamItem): item is DeltaStreamItem =>
  item.stream === 'agent' && (item.event.type === 'text.delta' || item.event.type === 'thinking.delta');

/** Whether two deltas continue one block, so their text may be concatenated. */
export const isSameDeltaBlock = (a: DeltaStreamItem, b: DeltaStreamItem): boolean =>
  a.event.type === b.event.type &&
  a.event.agentId === b.event.agentId &&
  a.sessionId === b.sessionId &&
  a.adapterId === b.adapterId &&
  a.parentSessionId === b.parentSessionId &&
  a.turnId === b.turnId;

export const toDirijenEvent = (item: StreamItem): DirijenEvent | null => {
  if (item.stream !== 'agent') return null;
  return {
    ...item.event,
    seq: item.seq,
    at: item.at,
    sessionId: item.sessionId,
    adapterId: item.adapterId,
    parentSessionId: item.parentSessionId,
    ...(item.turnId ? { turnId: item.turnId } : {}),
  };
};

export interface EventFilter {
  sessionId?: string;
  adapterId?: string;
  /** Only events after this sequence number (exclusive) — for backfill. */
  since?: number;
  /**
   * Keep only these event types. Applies to BOTH streams: the value may name an
   * `AgentEventType` or a `RuntimeEventType`. A runtime item's type is never in a
   * list of agent types, so naming types is also what excludes the other stream —
   * the honest reading of "only these".
   */
  types?: Array<AgentEventType | RuntimeEventType>;
  /** Include `stream: 'runtime'` items. Default true. */
  includeRuntime?: boolean;
  /** Only events of this core turn. */
  turnId?: string;
}
