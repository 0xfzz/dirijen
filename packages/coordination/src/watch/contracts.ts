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
}

export const DEFAULT_SETTLE_DELAY_MS = 250;
