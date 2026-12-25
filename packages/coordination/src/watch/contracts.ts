import type { AttentionRequest, Dirijen } from '@dirijen/protocol';
import type { Clock } from 'effect';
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
  readonly onAttentionRequested?: (participant: Participant, request: AttentionRequest) => Promise<void>;
  /** Named buffer/debounce/cleanup thresholds. */
  readonly limits?: Partial<WatchLimits>;
  readonly textBufferMaxChars?: number;
  readonly lagReconcileDelayMs?: number;
  readonly iteratorCleanupTimeoutMs?: number;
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
    | 'summaryMaxChars'
    | 'attentionLookbackLimit'
  > = {},
): WatchLimits {
  const base = { ...DEFAULT_WATCH_LIMITS, ...(opts.limits ?? {}) };
  return {
    textBufferMaxChars: Math.max(1, Math.floor(opts.textBufferMaxChars ?? base.textBufferMaxChars)),
    lagReconcileDelayMs: Math.max(0, opts.lagReconcileDelayMs ?? base.lagReconcileDelayMs),
    iteratorCleanupTimeoutMs: Math.max(0, opts.iteratorCleanupTimeoutMs ?? base.iteratorCleanupTimeoutMs),
    summaryMaxChars: Math.max(1, Math.floor(opts.summaryMaxChars ?? base.summaryMaxChars)),
    attentionLookbackLimit: Math.max(
      1,
      Math.floor(opts.attentionLookbackLimit ?? base.attentionLookbackLimit),
    ),
  };
}
