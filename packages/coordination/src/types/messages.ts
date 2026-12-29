/**
 * Message, event, journal, wait, and mailbox contracts.
 *
 * Re-exported from `../types.ts` so the public surface is unchanged.
 */
import type { Address, MessageId, MessageKind, MessageStatus, ParticipantId } from './primitives.ts';

/**
 * Where a message is on its way into the recipient's session.
 * Absent means the message is inbox-only and is never woken.
 */
export type DeliveryState = 'pending' | 'sending' | 'delivered' | 'undeliverable';

export interface CoordMessage {
  readonly id: MessageId;
  readonly seq: number;
  readonly rootId?: ParticipantId;
  readonly from: Address;
  readonly to: Address;
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly kind: MessageKind;
  readonly status: MessageStatus;
  readonly body: string;
  readonly options?: readonly string[];
  readonly answer?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
  readonly resolvedAt: number | null;
  /** Delivery tracking for woken messages; see {@link DeliveryState}. */
  readonly deliveryState?: DeliveryState;
  readonly deliveryAttempts?: number;
  readonly nextAttemptAt?: number | null;
  readonly deliveredAt?: number | null;
}

export interface CoordEvent {
  readonly seq: number;
  readonly type: string;
  readonly rootId?: ParticipantId;
  readonly subjectId?: string;
  readonly data: Record<string, unknown>;
  readonly ts: number;
}

export interface SendMessageInput {
  readonly from: Address;
  readonly to: Address;
  readonly rootId?: ParticipantId;
  readonly kind: MessageKind;
  readonly body: string;
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly options?: readonly string[];
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly idempotencyKey?: string;
  /** `false` keeps the message inbox-only: it is stored but never wakes the recipient. */
  readonly wake?: boolean;
}

export interface ReplyInput {
  readonly answer: string;
  readonly detail?: string;
  /** Defaults to the question's recipient (`question.to`). */
  readonly from?: Address;
}

export interface InboxFilter {
  readonly to: Address;
  readonly rootId?: ParticipantId;
  readonly afterSeq?: number;
  readonly status?: readonly MessageStatus[];
  readonly kind?: readonly MessageKind[];
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  readonly limit?: number;
  readonly markDelivered?: boolean;
}

export interface WaitForMessageInput {
  readonly to: Address;
  readonly rootId?: ParticipantId;
  readonly afterSeq?: number;
  readonly kind?: readonly MessageKind[];
  readonly threadId?: string;
  readonly replyToId?: MessageId;
  /** Only messages in these statuses; omitted matches every status. */
  readonly status?: readonly MessageStatus[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ReadEventsInput {
  readonly afterSeq?: number;
  /** Return events strictly older than this seq (Activity history pagination). */
  readonly beforeSeq?: number;
  /** When true with `limit`, return the latest `limit` events in ascending seq order. */
  readonly tail?: boolean;
  readonly rootId?: ParticipantId;
  readonly types?: readonly string[];
  readonly subjectId?: string;
  readonly limit?: number;
}

export interface EventReadResult {
  readonly headSeq: number;
  readonly events: CoordEvent[];
  readonly truncated: boolean;
}

export interface WaitInput {
  readonly afterSeq: number;
  readonly rootId?: ParticipantId;
  readonly types?: readonly string[];
  readonly subjectId?: string;
  readonly subjectIds?: readonly string[];
  readonly mode?: 'any' | 'all' | { readonly quorum: number };
  /**
   * Event types that always resolve the wait within root, ignoring `types` and
   * `subjectId` filters (e.g. questions/escalations interrupting an agent wait).
   */
  readonly interruptTypes?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface WaitResult {
  readonly settled: boolean;
  readonly headSeq: number;
  readonly events: CoordEvent[];
  readonly truncated: boolean;
}

export interface MailboxPort {
  send(input: SendMessageInput): Promise<CoordMessage>;
  reply(messageId: MessageId, input: ReplyInput): Promise<CoordMessage>;
  get(id: MessageId): Promise<CoordMessage | null>;
  inbox(filter: InboxFilter): Promise<CoordMessage[]>;
  ack(ids: readonly MessageId[], recipient: Address): Promise<number>;
  waitForMessage(input: WaitForMessageInput): Promise<CoordMessage | null>;
  expire(messageId: MessageId): Promise<void>;
}

export interface WaitPort {
  wait(input: WaitInput): Promise<WaitResult>;
}

export interface JournalPort extends WaitPort {
  append(input: {
    type: string;
    rootId?: ParticipantId;
    subjectId?: string;
    data?: Record<string, unknown>;
  }): Promise<CoordEvent>;
  read(input?: ReadEventsInput): Promise<EventReadResult>;
  head(): Promise<number>;
  subscribe(listener: (event: CoordEvent) => void): () => void;
}
