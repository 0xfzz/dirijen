/**
 * The ACP spec: core's `BaseSpec`, plus what only an ACP harness needs.
 *
 * Everything here used to live in core's contract. It moved out because ACP is a
 * protocol some harnesses happen to speak, not part of the Dirijen Protocol:
 * whether a harness is wrapped over ACP is that wrapper's decision.
 */

import type { AttentionSpec, BaseSpec, ModelsSpec, ToolNormalizerSpec } from '@dirijen/harness-kit';
import type { AgentEvent, AttentionRequestDraft, Usage } from '@dirijen/protocol/adapter';
import type {
  AcpForkSpec,
  AcpModelSetSpec,
  AcpModeSetSpec,
  AcpPermissionFields,
} from './transport/protocol.ts';
import type { UpdateMarker } from './transport/updates.ts';

/** How the handshake (`session/new`) reports models. */
export interface ModelSessionSpec {
  /** The array of models in the handshake result. */
  list?: (result: unknown) => unknown[] | undefined;
  id: (element: unknown) => string | undefined;
  name?: (element: unknown) => string | undefined;
  /** The model the harness is actually on. */
  current?: (result: unknown) => string | undefined;
}

/** How to switch models in-band. Canonical shape lives in `transport/protocol.ts`. */
export type ModelSetSpec = AcpModelSetSpec;

export interface AcpModelsSpec extends ModelsSpec {
  session?: ModelSessionSpec;
  set?: ModelSetSpec;
}

export interface ModeLaunchSpec {
  /** Extra CLI launch flags appended when this permission mode is active. */
  args: readonly string[];
  /** Optional mode metadata exposed in `session.started` alongside ACP modes. */
  name?: string;
  detail?: string;
}

/**
 * How a mid-session mode change is delivered.
 *
 * ACP is migrating session modes to Config Options, but `session/set_mode` is
 * what an agent answers today. Re-sent every turn, because the transport starts
 * a fresh process per turn and a new process is back on its default.
 */
export interface ModesSpec {
  set: AcpModeSetSpec;
}

/**
 * How to branch a session, for an agent that extends the protocol.
 *
 * ACP v1 defines no `session/fork` — `session/new`, `session/load` and
 * `session/resume` are the whole lifecycle. So fork is OFF unless a spec names
 * the extension method that implements it.
 */
export type ForkSpec = AcpForkSpec;

export interface AcpAttentionSpec extends AttentionSpec {
  /**
   * Recognise a decision question in a `session/update` and turn it into a
   * draft, or return `null` if this update is not a question. Declared by the
   * wrapper, so the transport holds no vendor vocabulary.
   */
  question?: (update: unknown) => AttentionRequestDraft | null;
  /** Where a permission request's human-facing fields live. */
  permission?: AcpPermissionFields;
}

/** What a completed compaction prompt turn reported when ACP's own update was absent. */
export interface CompactTurnResult {
  stopReason: string;
  /** Latest usage update emitted while the compaction prompt ran, if any. */
  usageUpdate?: Usage;
  /** Usage reported on the `session/prompt` reply, if any. */
  turnUsage?: Usage;
  /** True if any `error` event was emitted while the compaction prompt ran. */
  hadError: boolean;
  /** Accumulated assistant text emitted while the compaction prompt ran, if any. */
  text: string;
}

/**
 * A compaction request sent as a normal prompt — ACP has no `session/compact`.
 * The harness reports its own lifecycle via `compaction_update`.
 */
export interface CompactSpec {
  /** Prompt text, e.g. `/compact`. */
  prompt: string;
  /** Recognise a harness-specific compaction marker when ACP's update is absent. */
  marker?: UpdateMarker;
  /**
   * Hold `usage_update` frames emitted before a compaction outcome arrives.
   * Harnesses that execute `/compact` as a regular summarization prompt often emit
   * `usage_update` for the summarization call itself (the pre-compaction context
   * size), which would otherwise overwrite or freeze the context meter.
   */
  holdPromptUsage?: boolean;
  /**
   * Synthesize compaction outcome (and optional fresh usage) from the prompt's
   * completion when the harness neither sent ACP `compaction_update` nor matched
   * `marker`.
   */
  fromTurn?: (result: CompactTurnResult) => AgentEvent[] | undefined;
}

/** One child (subagent) session frame, translated.
 *
 * The transport stamps this `agentId` onto every event that carries one, so a
 * client can read a subagent's work apart from the main thread's — a wrapper
 * returns its child's events untagged and never repeats the tagging itself.
 */
export interface SubagentFrame {
  agentId: string;
  /** `subagent.started` / `subagent.finished` open and close the child; the rest ride along. */
  events: AgentEvent[];
}

/**
 * A child-session channel: how a harness reports its subagents.
 *
 * ACP v1 has no subagent concept, and a harness that runs child sessions cannot
 * put their frames in `session/update` without lying about which session they
 * belong to. So it ships them on its own notification method — and the wrapper
 * names that method here, so the transport stays free of vendor vocabulary.
 */
export interface SubagentChannelSpec {
  /** The JSON-RPC notification method that carries child frames. */
  method: string;
  /** One frame -> the child it belongs to and the events it carries, or `null`. */
  frame: (params: unknown) => SubagentFrame | null;
}

/**
 * A client-rendered FORM request: the agent hands the UI a JSON Schema and waits
 * for the values (`elicitation/create`, ACP's port of MCP elicitation).
 *
 * The envelope is the protocol's; the schema is the harness's, so the schema's
 * vocabulary lives in the wrapper and the transport stays vendor-free. Declaring
 * this is what makes the capability true: the transport advertises
 * `elicitation` in `initialize` only when a spec has one, because announcing a
 * form channel we cannot serve would have the agent ask and never get an answer.
 */
export interface ElicitationSpec {
  /** `initialize.clientCapabilities.elicitation`, announced verbatim. */
  capabilities: Record<string, unknown>;
  /** One request -> the form to show, or `null` to refuse it (answered as cancel). */
  ask: (params: unknown) => AttentionRequestDraft | null;
}

/**
 * Optional per-task liveness probe for harnesses whose background tasks do
 * not always emit a structured finish frame over ACP.
 *
 * `pidFromUpdate` extracts `{ taskId, pid }` from a `session/update` frame;
 * the transport records it per process and polls `isAlive` after
 * `session/prompt` settles so an exited task closes cleanly instead of holding
 * the turn open until the full background hold ceiling.
 */
export interface TaskLivenessSpec {
  pidFromUpdate: (update: Record<string, unknown>) => { taskId: string; pid: number } | null;
  isAlive: (pid: number) => boolean;
  pollMs?: number;
}

/** Hold/tail durations for a settled turn that still has live children/tasks. */
export interface AcpHoldTimeouts {
  readonly subagentMs?: number;
  readonly backgroundTaskMs?: number;
  readonly tailQuietMs?: number;
  readonly backgroundTailQuietMs?: number;
}

/** Optional spec-level ACP timeouts, holds, polls, and capture caps. */
export interface AcpTimeoutsSpec {
  /** Session setup handshake timeout (ms, default 30000). */
  readonly setupMs?: number;
  /** Per-control request reply timeout (ms, default 10000). */
  readonly controlMs?: number;
  /** Grace wait after `session/cancel` before stopping the tree (ms, default 2000). */
  readonly cancelGraceMs?: number;
  /** OS PID liveness poll interval for tracked background tasks (ms, default 1000). */
  readonly taskPollMs?: number;
  /** Max compaction text chars captured for `fromTurn` synthesis (default 4096). */
  readonly compactTextMaxChars?: number;
  /** Turn hold/tail durations. */
  readonly holds?: AcpHoldTimeouts;
}

/**
 * A harness that speaks ACP (JSON-RPC 2.0 over stdio).
 */
export interface AcpAdapterSpec extends Omit<BaseSpec, 'models' | 'attention'> {
  /** e.g. `['mytool', 'acp']`. */
  argv: string[];
  models?: AcpModelsSpec;
  attention?: AcpAttentionSpec;
  /** Optional spec-level timeouts, hold durations, poll intervals, and caps. */
  timeouts?: AcpTimeoutsSpec;
  /** How to change mode mid-session. */
  modes?: ModesSpec;
  /**
   * CLI launch flags required by specific permission modes (e.g. `bypass`
   * needing `--dangerously-skip-permissions` at process start).
   */
  modeLaunchArgs?: Readonly<Record<string, ModeLaunchSpec>>;
  /** An extension method that branches a session. Omit for none. */
  fork?: ForkSpec;
  /** How to ask this harness to compact a long-lived session. Omit for none. */
  compact?: CompactSpec;
  /**
   * Extra vendor `session/update` markers, applied alongside `compact.marker`.
   *
   * A harness can extend ACP's update vocabulary beyond the spec'd frames (a
   * provider retry notice is the common case). Recognised frames become typed
   * events instead of `raw`, which a client can then actually show.
   */
  markers?: UpdateMarker[];
  /**
   * Per-process vendor markers, built fresh for each ACP process.
   *
   * Static `markers` are shared by every session this adapter opens; a factory
   * gives a mapper process-local state (for example following a spawned child
   * from its tool call to its result) without leaking it across sessions.
   */
  markersFor?: () => UpdateMarker[];
  /**
   * Optional liveness probe for background tasks whose harness may resume
   * internally without emitting a structured finish frame over ACP.
   */
  taskLiveness?: TaskLivenessSpec;
  /**
   * Extra `initialize.clientCapabilities._meta`, announced verbatim.
   *
   * A cabinet of ACP extensions is negotiated this way: the agent advertises
   * support in `agentCapabilities._meta`, the client opts in by repeating the key
   * under `clientCapabilities._meta`. Without this the transport could only opt
   * into extensions it knows by name, which is the wrong side of the boundary.
   */
  clientMeta?: Record<string, unknown>;
  /** How this harness reports child (subagent) sessions, when it runs any. */
  subagents?: SubagentChannelSpec;
  /** How this harness asks the client to fill a form mid-turn. Omit for none. */
  elicitations?: ElicitationSpec;
  /**
   * Does this harness honour `session/cancel`?
   *
   * Defaults to `true`, because the protocol defines it; set `false` only for an
   * agent known to ignore it, so an interrupt goes straight to the process tree
   * instead of waiting out the grace period.
   */
  cancel?: boolean;
  /** Optional harness-specific canonical tool activity mapper. */
  tools?: ToolNormalizerSpec;
}
