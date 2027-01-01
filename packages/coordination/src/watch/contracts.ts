import type { AttentionRequest, Dirijen, StreamItem } from '@dirijen/protocol';
import type * as Clock from 'effect/Clock';
import type { JournalService } from '../journal.ts';
import type { ParentWakeService } from '../parent-wake.ts';
import type { CoordStore } from '../store.ts';
import type { CoordHooksPort, MailboxPort, Participant, ParticipantId, WatchPort } from '../types.ts';

export interface WatchService extends WatchPort {
  reconcileOnBoot(): Promise<void>;
  armTimeout(participantId: ParticipantId, timeoutMs: number): void;
  clearTimeout(participantId: ParticipantId): void;
  pauseTimeout(participantId: ParticipantId): void;
  resumeTimeout(participantId: ParticipantId): void;
  markFailed(participantId: ParticipantId, message: string, reason?: string): Promise<Participant | null>;
  evictParticipant(participantId: ParticipantId, sessionId?: string | null): void;
  close(): Promise<void>;
}

/** Named watcher thresholds, overridable per service. */
export interface WatchLimits {
  /** Max characters buffered from assistant deltas for implicit summaries. */
  readonly textBufferMaxChars: number;
  /** Debounce before reconciling a lagged runtime event stream (ms). */
  readonly lagReconcileDelayMs: number;
  /** Timeout for releasing an event iterator on shutdown (ms). */
  readonly iteratorCleanupTimeoutMs: number;
  /** Initial delay before auto-resubscribing after the runtime iterator ends/errors (ms). */
  readonly reconnectInitialDelayMs: number;
  /** Upper bound for exponential resubscribe backoff (ms). */
  readonly reconnectMaxDelayMs: number;
  /** Max characters of implicit summary harvested from a finished turn. */
  readonly summaryMaxChars: number;
  /** Tail size when scanning for an existing attention.resolved event. */
  readonly attentionLookbackLimit: number;
}

export const DEFAULT_SETTLE_DELAY_MS = 250;

export const DEFAULT_WATCH_LIMITS: WatchLimits = Object.freeze({
  textBufferMaxChars: 4_000,
  lagReconcileDelayMs: 25,
  iteratorCleanupTimeoutMs: 100,
  reconnectInitialDelayMs: 50,
  reconnectMaxDelayMs: 2_000,
  summaryMaxChars: 2_000,
  attentionLookbackLimit: 200,
});

export interface WatchOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly mailbox: MailboxPort;
  readonly dirijen?: Dirijen;
  readonly hooks?: CoordHooksPort;
  readonly parentWake?: ParentWakeService;
  readonly settleDelayMs?: number;
  readonly now?: () => number;
  /** Optional Clock (e.g. Effect TestClock) used for supervised countdowns. */
  readonly clock?: Clock.Clock | undefined;
  readonly onSlotFreed?: (rootId: ParticipantId) => Promise<void>;
  /** Sees every stream item before the watcher acts on it. */
  readonly observeItem?: (item: StreamItem) => Promise<void>;
  readonly onAttentionRequested?: (participant: Participant, request: AttentionRequest) => Promise<void>;
  /** Named buffer/debounce/cleanup thresholds. */
  readonly limits?: Partial<WatchLimits>;
  readonly textBufferMaxChars?: number;
  readonly lagReconcileDelayMs?: number;
  readonly iteratorCleanupTimeoutMs?: number;
  readonly reconnectInitialDelayMs?: number;
  readonly reconnectMaxDelayMs?: number;
  readonly summaryMaxChars?: number;
  readonly attentionLookbackLimit?: number;
}

export function resolveWatchLimits(
  opts: Pick<
    WatchOptions,
    | 'limits'
    | 'textBufferMaxChars'
    | 'lagReconcileDelayMs'
    | 'iteratorCleanupTimeoutMs'
    | 'reconnectInitialDelayMs'
    | 'reconnectMaxDelayMs'
    | 'summaryMaxChars'
    | 'attentionLookbackLimit'
  > = {},
): WatchLimits {
  const base = { ...DEFAULT_WATCH_LIMITS, ...(opts.limits ?? {}) };
  const reconnectInitialDelayMs = Math.max(
    0,
    Math.floor(opts.reconnectInitialDelayMs ?? base.reconnectInitialDelayMs),
  );
  return {
    textBufferMaxChars: Math.max(1, Math.floor(opts.textBufferMaxChars ?? base.textBufferMaxChars)),
    lagReconcileDelayMs: Math.max(0, opts.lagReconcileDelayMs ?? base.lagReconcileDelayMs),
    iteratorCleanupTimeoutMs: Math.max(0, opts.iteratorCleanupTimeoutMs ?? base.iteratorCleanupTimeoutMs),
    reconnectInitialDelayMs,
    reconnectMaxDelayMs: Math.max(
      reconnectInitialDelayMs,
      Math.floor(opts.reconnectMaxDelayMs ?? base.reconnectMaxDelayMs),
    ),
    summaryMaxChars: Math.max(1, Math.floor(opts.summaryMaxChars ?? base.summaryMaxChars)),
    attentionLookbackLimit: Math.max(
      1,
      Math.floor(opts.attentionLookbackLimit ?? base.attentionLookbackLimit),
    ),
  };
}

/** Exponential reconnect backoff capped at `reconnectMaxDelayMs`. */
export function watchReconnectDelayMs(
  attempt: number,
  limits: Pick<WatchLimits, 'reconnectInitialDelayMs' | 'reconnectMaxDelayMs'>,
): number {
  const initial = Math.max(0, limits.reconnectInitialDelayMs);
  const max = Math.max(initial, limits.reconnectMaxDelayMs);
  const exponent = Math.min(Math.max(0, Math.floor(attempt)), 30);
  return Math.min(max, initial * 2 ** exponent);
}

/** Bounded attempt counter used to pick the next reconnect delay. */
export function nextWatchReconnectAttempt(attempt: number): number {
  return Math.min(Math.max(0, Math.floor(attempt)) + 1, 30);
}

/** Live subscription filter: replay from the last observed seq after reconnect. */
export function watchReconnectFilter(lastSeq: number | null): { readonly since: number } | undefined {
  return lastSeq === null ? undefined : { since: lastSeq };
}

/** Advance the reconnect cursor; lag notices never advance past missed events. */
export function advanceWatchLastSeq(
  lastSeq: number | null,
  itemSeq: number,
  isLagNotice: boolean,
): number | null {
  if (isLagNotice || !Number.isFinite(itemSeq)) return lastSeq;
  return Math.max(lastSeq ?? 0, itemSeq);
}
