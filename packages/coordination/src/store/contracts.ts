/**
 * Coordination store public contracts.
 */
import type { SqlDatabase, SqlDriver } from '@dirijen/platform';
import type { DelegationStore } from '../delegation/types.ts';
import type {
  Address,
  AgentCatalogEntry,
  CoordEvent,
  CoordMessage,
  CoordRun,
  CoordRunState,
  CoordStateEntry,
  DeliveryState,
  EventReadResult,
  MessageId,
  MessageKind,
  MessageStatus,
  Participant,
  ParticipantId,
  ParticipantState,
  ReadEventsInput,
  WorkspaceId,
  WorkspaceLease,
} from '../types.ts';
import type { LeaseRecord, QueuedBriefPayload } from './rows.ts';

export interface CoordStore extends DelegationStore {
  putRun(run: CoordRun): void;
  getRun(id: ParticipantId): CoordRun | null;
  getRunByOriginSessionId(originSessionId: string): CoordRun | null;
  listRunsByOriginSessionId(originSessionId: string): CoordRun[];
  listRuns(filter?: {
    readonly cwd?: string;
    readonly kind?: string;
    readonly state?: CoordRunState;
    readonly limit?: number;
  }): CoordRun[];

  putParticipant(participant: Participant, idempotencyKey?: string): void;
  getParticipantByIdempotencyKey(rootId: ParticipantId, idempotencyKey: string): Participant | null;
  sumTurnsByRoot(rootId: ParticipantId): number;
  setQueuedBrief(participantId: ParticipantId, payload: QueuedBriefPayload | null): void;
  getQueuedBrief(participantId: ParticipantId): QueuedBriefPayload | null;
  getParticipant(id: ParticipantId): Participant | null;
  getParticipantByAddress(address: Address): Participant | null;
  getParticipantBySessionId(sessionId: string): Participant | null;
  getParticipantByName(rootId: ParticipantId, name: string): Participant | null;
  listParticipants(filter?: {
    readonly rootId?: ParticipantId;
    readonly parentId?: ParticipantId | null;
    readonly role?: string;
    readonly state?: ParticipantState;
  }): Participant[];
  countParticipantsByRoot(rootId: ParticipantId): number;
  findCoordinator(): Participant | null;
  findCoordinatorByCwd(cwd: string): Participant | null;

  insertMessage(message: Omit<CoordMessage, 'seq'>, idempotencyKey?: string): CoordMessage;
  getMessageByIdempotencyKey(rootId: ParticipantId, idempotencyKey: string): CoordMessage | null;
  getMessage(id: MessageId): CoordMessage | null;
  listMessages(filter?: {
    readonly afterSeq?: number;
    readonly rootId?: ParticipantId;
    readonly to?: Address;
    readonly from?: Address;
    readonly status?: readonly MessageStatus[];
    readonly kind?: readonly MessageKind[];
    readonly threadId?: string;
    readonly replyToId?: MessageId;
    readonly limit?: number;
  }): CoordMessage[];
  countMessagesByRoot(rootId: ParticipantId): number;
  markMessagesDelivered(ids: readonly MessageId[], recipient: Address): number;
  answerQuestion(messageId: MessageId, answer: string, resolvedAt: number): boolean;
  expireQuestion(messageId: MessageId, resolvedAt: number): boolean;
  /** Start (or update) delivery tracking for a message; a no-op for unknown ids. */
  setMessageDelivery(
    id: MessageId,
    patch: {
      readonly state: DeliveryState;
      readonly attempts?: number;
      readonly nextAttemptAt?: number | null;
      readonly deliveredAt?: number | null;
    },
  ): boolean;
  /** Tracked messages in any of `states`, oldest first; `dueAt` hides ones backing off. */
  listDeliveries(filter: {
    readonly states: readonly DeliveryState[];
    readonly to?: Address;
    readonly dueAt?: number;
    readonly limit?: number;
  }): CoordMessage[];
  /** Mark tracked messages delivered; returns how many changed. */
  markDeliveryDelivered(ids: readonly MessageId[], deliveredAt: number): number;
  /** Boot recovery: a `sending` row was in flight when the host stopped, so make it pending again. */
  resetSendingDeliveries(): number;

  appendEvent(input: {
    readonly type: string;
    readonly rootId?: ParticipantId;
    readonly subjectId?: string;
    readonly data: Record<string, unknown>;
    readonly ts: number;
  }): CoordEvent;
  readEvents(input?: ReadEventsInput): EventReadResult;
  headSeq(): number;

  putLease(lease: LeaseRecord): void;
  getLeaseByTokenHash(tokenSha256: string): LeaseRecord | null;
  getLatestLeaseBySubject(subjectId: ParticipantId): LeaseRecord | null;
  revokeLeasesBySubject(subjectId: ParticipantId, revokedAt: number): void;

  putWorkspace(lease: WorkspaceLease): void;
  getWorkspaceByParticipant(participantId: ParticipantId): WorkspaceLease | null;
  /** Leases not yet integrated or discarded through the integrator. */
  listOpenWorkspaces(): WorkspaceLease[];
  markWorkspaceIntegrated(id: WorkspaceId, integratedAt: number): void;

  putCatalogEntry(entry: Omit<AgentCatalogEntry, 'source'>): void;
  getCatalogEntry(id: string): AgentCatalogEntry | null;
  listCatalogEntries(): AgentCatalogEntry[];
  deleteCatalogEntry(id: string): boolean;

  getStateEntry(rootId: ParticipantId, key: string): CoordStateEntry | null;
  putStateEntry(input: {
    readonly rootId: ParticipantId;
    readonly key: string;
    readonly valueJson: string;
    readonly value: unknown;
    readonly expectedVersion?: number;
    readonly updatedBy: string;
    readonly updatedAt: number;
  }): { readonly entry: CoordStateEntry; readonly status: 'ok' | 'conflict' };
  listStateEntries(
    rootId: ParticipantId,
    opts?: { readonly prefix?: string; readonly limit?: number },
  ): CoordStateEntry[];
  countStateEntriesByRoot(rootId: ParticipantId): number;
  deleteStateEntry(
    rootId: ParticipantId,
    key: string,
    expectedVersion?: number,
  ): 'deleted' | 'missing' | 'conflict';

  /** Spend budget rows, stored as JSON owned by `budget/`. */
  getBudgetRecord(rootId: string): string | null;
  putBudgetRecord(rootId: string, data: string): void;
  getUsageCursor(sessionId: string): string | null;
  putUsageCursor(sessionId: string, data: string): void;

  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface CoordStoreOptions {
  readonly path?: string;
  readonly db?: SqlDatabase;
  readonly driver?: SqlDriver;
  readonly readonly?: boolean;
  readonly retainEvents?: number;
  /** Number of event writes between retention prune sweeps. Default 1000. */
  readonly eventPruneInterval?: number;
}
