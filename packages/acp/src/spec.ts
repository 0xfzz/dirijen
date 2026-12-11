/**
 * The ACP spec: core's `BaseSpec`, plus what only an ACP harness needs.
 *
 * Everything here used to live in core's contract. It moved out because ACP is a
 * protocol some harnesses happen to speak, not part of the Dirijen Protocol:
 * whether a harness is wrapped over ACP is that wrapper's decision.
 */
import type { AgentEvent, AttentionRequestDraft, Usage } from '@dirijen/core/adapter';
import type { AttentionSpec, BaseSpec, ModelsSpec } from '@dirijen/exec';
import type { CompactionMarker } from './transport/protocol.ts';

/** How the handshake (`session/new`) reports models. */
export interface ModelSessionSpec {
  /** The array of models in the handshake result. */
  list?: (result: unknown) => unknown[] | undefined;
  id: (element: unknown) => string | undefined;
  name?: (element: unknown) => string | undefined;
  /** The model the harness is actually on. */
  current?: (result: unknown) => string | undefined;
}

/** How to switch models in-band. */
export interface ModelSetSpec {
  method: string;
  /** Params for the switch request. Re-sent every turn (a new process forgets). */
  params: (vars: { session: string; model: string }) => unknown;
}

export interface AcpModelsSpec extends ModelsSpec {
  session?: ModelSessionSpec;
  set?: ModelSetSpec;
}

/**
 * How a mid-session mode change is delivered.
 *
 * ACP is migrating session modes to Config Options, but `session/set_mode` is
 * what an agent answers today. Re-sent every turn, because the transport starts
 * a fresh process per turn and a new process is back on its default.
 */
export interface ModesSpec {
  set: { method: string; params: (vars: { session: string; mode: string }) => unknown };
}

/**
 * How to branch a session, for an agent that extends the protocol.
 *
 * ACP v1 defines no `session/fork` — `session/new`, `session/load` and
 * `session/resume` are the whole lifecycle. So fork is OFF unless a spec names
 * the extension method that implements it.
 */
export interface ForkSpec {
  method: string;
  params: (vars: { session: string; cwd: string }) => unknown;
}

export interface AcpAttentionSpec extends AttentionSpec {
  /**
   * Recognise a decision question in a `session/update` and turn it into a
   * draft, or return `null` if this update is not a question. Declared by the
   * wrapper, so the transport holds no vendor vocabulary.
   */
  question?: (update: unknown) => AttentionRequestDraft | null;
  /** Where a permission request's human-facing fields live. */
  permission?: {
    detail?: (toolCall: Record<string, unknown>) => string | undefined;
    command?: (toolCall: Record<string, unknown>) => string | undefined;
    path?: (toolCall: Record<string, unknown>) => string | undefined;
  };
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
  marker?: CompactionMarker;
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

/** A harness that speaks ACP (JSON-RPC 2.0 over stdio). */
export interface AcpAdapterSpec extends Omit<BaseSpec, 'models' | 'attention'> {
  /** e.g. `['mytool', 'acp']`. */
  argv: string[];
  models?: AcpModelsSpec;
  attention?: AcpAttentionSpec;
  /** How to change mode mid-session. */
  modes?: ModesSpec;
  /** An extension method that branches a session. Omit for none. */
  fork?: ForkSpec;
  /** How to ask this harness to compact a long-lived session. Omit for none. */
  compact?: CompactSpec;
  /**
   * Does this harness honour `session/cancel`?
   *
   * Defaults to `true`, because the protocol defines it; set `false` only for an
   * agent known to ignore it, so an interrupt goes straight to the process tree
   * instead of waiting out the grace period.
   */
  cancel?: boolean;
}
