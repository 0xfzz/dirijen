/**
 * Ports the watch stream handlers are built over.
 */
import type { AttentionOutcome, AttentionRequest, Dirijen, StreamItem } from '@dirijen/protocol';
import type * as EffectValue from 'effect/Effect';
import type * as FiberMap from 'effect/FiberMap';
import type * as FiberSet from 'effect/FiberSet';
import type { JournalService } from '../journal.ts';
import type { TurnEndVerdict } from '../policy/outcome.ts';
import type { SettlementDeps } from '../settlement.ts';
import type { CoordStore } from '../store.ts';
import type { Participant, ParticipantId } from '../types.ts';
import type { WatchLimits } from './contracts.ts';

interface WatchServicesPort {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly runtime?: Dirijen;
  readonly settlement: SettlementDeps;
  readonly callbacks: {
    readonly isClosed: () => boolean;
    readonly onSlotFreed?: (rootId: ParticipantId) => Promise<void>;
    readonly onAttentionRequested?: (participant: Participant, request: AttentionRequest) => Promise<void>;
    readonly observeItem?: (item: StreamItem) => Promise<void>;
  };
}

interface WatchStreamStatePort {
  readonly watchedIds: Set<ParticipantId>;
  readonly textBuffers: Map<string, string>;
  readonly queuedCounts: Map<string, number>;
}

interface WatchSubscriptionPort {
  running: boolean;
  lagReconcileInFlight: Promise<void> | null;
  lagTimerArmed: boolean;
  reconnectAttempt: number;
  lastSeq: number | null;
}

interface WatchTimePort {
  readonly now: () => number;
  readonly settleDelayMs: number;
  readonly limits: WatchLimits;
}

interface WatchSchedulerPort {
  readonly settleTimers: FiberMap.FiberMap<ParticipantId>;
  readonly tasks: FiberSet.FiberSet<unknown>;
  readonly fork: <A, E>(effect: EffectValue.Effect<A, E>) => ReturnType<typeof EffectValue.runFork>;
  readonly runTask: (label: string, body: () => Promise<unknown>) => void;
  readonly scheduleTimer: (
    timers: FiberMap.FiberMap<ParticipantId>,
    participantId: ParticipantId,
    delayMs: number,
    label: string,
    body: () => Promise<unknown>,
  ) => void;
}

interface WatchParticipantControlPort {
  readonly clearSettleTimer: (id: ParticipantId) => void;
  readonly clearTimeoutTimer: (id: ParticipantId) => void;
  readonly pauseTimeout: (participantId: ParticipantId) => void;
  readonly resumeTimeout: (participantId: ParticipantId) => void;
  readonly markFailed: (
    participantId: ParticipantId,
    message: string,
    reason?: string,
  ) => Promise<Participant | null>;
  readonly armTimeout: (participantId: ParticipantId, timeoutMs: number) => void;
  /** Settle a participant whose turn ended early (cut off or refused), keeping its partial output. */
  readonly failEarlyTurn: (
    participantId: ParticipantId,
    verdict: Exclude<TurnEndVerdict, 'complete'>,
    stopReason: string,
  ) => Promise<Participant | null>;
  readonly hasPendingAsks: (participant: Participant) => boolean;
  readonly scheduleImplicitSettle: (participantId: ParticipantId) => void;
  readonly reconcileRuntimeAttention: (
    participant: Participant,
    requestId: string,
    event: { readonly type: 'answered'; readonly outcome: AttentionOutcome } | { readonly type: 'expired' },
  ) => Promise<void>;
  readonly hasRemainingPendingEscalations: (participant: Participant) => boolean;
}

export interface WatchHandlerPorts {
  readonly services: WatchServicesPort;
  readonly state: WatchStreamStatePort;
  readonly subscription: WatchSubscriptionPort;
  readonly time: WatchTimePort;
  readonly scheduler: WatchSchedulerPort;
  readonly participants: WatchParticipantControlPort;
}
