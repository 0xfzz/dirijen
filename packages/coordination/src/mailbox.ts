/**
 * P2 — Mailbox.
 *
 * Address-to-address messages with reply correlation. Peer-to-peer and
 * parent-child use the same envelope; `ask --wait` is a question plus
 * `waitForMessage`, backed by the journal cursor so an answer that arrived
 * before the waiter registered is still returned immediately.
 */

import { isChannelAddress, newMessageId } from './ids.ts';
import type { JournalService } from './journal.ts';
import { assertSameMessagePayload, messagePayloadFingerprint } from './messaging/idempotency.ts';
import type { CoordStore } from './store.ts';
import {
  type Address,
  CoordError,
  type CoordHooksPort,
  type CoordMessage,
  DEFAULT_COORD_CAPS,
  type InboxFilter,
  type MailboxPort,
  type MessageId,
  type ReplyInput,
  type SendMessageInput,
  type WaitForMessageInput,
} from './types.ts';

export const MAX_MESSAGE_BYTES = 64 * 1024;

export interface MailboxOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly hooks?: CoordHooksPort;
  readonly now?: () => number;
  /** Max UTF-8 bytes per message body/title/answer. Default 64 KiB. */
  readonly maxMessageBytes?: number;
}

function assertValidBodyText(value: string, label: string, maxBytes = MAX_MESSAGE_BYTES): void {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CoordError('INVALID_STATE', `${label} is empty`);
  }
  if (value.includes('\0')) {
    throw new CoordError('INVALID_STATE', `${label} must not contain NUL bytes`);
  }
  if (Buffer.byteLength(value, 'utf8') > maxBytes) {
    throw new CoordError('CAP_EXCEEDED', `${label} exceeds ${maxBytes} bytes`);
  }
}

const ALLOWED_KINDS: readonly string[] = [
  'instruction',
  'question',
  'answer',
  'progress',
  'report',
  'escalation',
  'notice',
];

/** Input checks that need no storage; shared with the messaging service so errors keep their precedence. */
export function assertSendable(input: SendMessageInput, maxBytes = MAX_MESSAGE_BYTES): void {
  if (!ALLOWED_KINDS.includes(input.kind)) {
    throw new CoordError('INVALID_STATE', `unknown message kind '${input.kind}'`);
  }
  if (typeof input.from !== 'string' || input.from.trim() === '') {
    throw new CoordError('INVALID_STATE', 'message sender is required');
  }
  if (typeof input.to !== 'string' || input.to.trim() === '') {
    throw new CoordError('INVALID_STATE', 'message recipient is required');
  }
  assertValidBodyText(input.body, 'message body', maxBytes);
}

export function createMailbox(opts: MailboxOptions): MailboxPort {
  const { store, journal, hooks } = opts;
  const now = opts.now ?? (() => Date.now());
  const maxMessageBytes = Math.max(1, Math.floor(opts.maxMessageBytes ?? MAX_MESSAGE_BYTES));
  const assertBody = (value: string, label: string): void =>
    assertValidBodyText(value, label, maxMessageBytes);

  const emitSent = async (message: CoordMessage): Promise<void> => {
    await journal.append({
      type: 'message.sent',
      ...(message.rootId !== undefined ? { rootId: message.rootId } : {}),
      subjectId: message.to,
      data: {
        messageId: message.id,
        from: message.from,
        to: message.to,
        kind: message.kind,
        status: message.status,
        body: message.body,
        ...(message.threadId !== undefined ? { threadId: message.threadId } : {}),
        ...(message.replyToId !== undefined ? { replyToId: message.replyToId } : {}),
        ...(message.options !== undefined ? { options: message.options } : {}),
        ...(message.answer !== undefined ? { answer: message.answer } : {}),
        ...(message.meta !== undefined ? { meta: message.meta } : {}),
        ...(message.resolvedAt !== null ? { resolvedAt: message.resolvedAt } : {}),
      },
    });
  };

  const send = async (input: SendMessageInput): Promise<CoordMessage> => {
    assertSendable(input, maxMessageBytes);

    if (hooks?.beforeMessage !== undefined) {
      const decision = await hooks.beforeMessage({ input });
      if (decision?.cancel === true) {
        throw new CoordError('UNAUTHORISED', decision.reason ?? 'message cancelled by hook');
      }
    }

    const rootId =
      input.rootId ??
      store.getParticipantByAddress(input.to)?.rootId ??
      store.getParticipantByAddress(input.from)?.rootId;

    const idempotencyKey =
      input.idempotencyKey !== undefined && input.idempotencyKey.trim() !== ''
        ? input.idempotencyKey.trim()
        : undefined;
    // Validate metadata before SQLite sees it, including first writes with a fresh key.
    const fingerprintInput = {
      ...input,
      ...(rootId !== undefined ? { rootId } : {}),
    };
    messagePayloadFingerprint(fingerprintInput);

    const inserted = store.transaction(() => {
      if (rootId !== undefined && idempotencyKey !== undefined) {
        const existing = store.getMessageByIdempotencyKey(rootId, idempotencyKey);
        if (existing !== null) {
          assertSameMessagePayload(existing, fingerprintInput, idempotencyKey);
          return { message: existing, deduplicated: true };
        }
      }
      if (rootId !== undefined) {
        const count = store.countMessagesByRoot(rootId);
        if (count >= DEFAULT_COORD_CAPS.maxMessagesPerRoot * 10) {
          // Hard safety fallback; per-lease maxMessagesPerRoot is checked at broker/authority layer.
          throw new CoordError('CAP_EXCEEDED', `root '${rootId}' exceeded message storage limit`);
        }
      }

      const createdAt = now();
      const message = store.insertMessage(
        {
          id: newMessageId(),
          ...(rootId !== undefined ? { rootId } : {}),
          from: input.from,
          to: input.to,
          kind: input.kind,
          status: 'pending',
          body: input.body,
          ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
          ...(input.replyToId !== undefined ? { replyToId: input.replyToId } : {}),
          ...(input.options !== undefined ? { options: [...input.options] } : {}),
          ...(input.meta !== undefined ? { meta: input.meta } : {}),
          createdAt,
          resolvedAt: null,
        },
        idempotencyKey,
      );
      return { message, deduplicated: false };
    });

    if (inserted.deduplicated) {
      return inserted.message;
    }
    const message = inserted.message;
    await emitSent(message);
    if (isChannelAddress(message.to)) {
      await journal.append({
        type: 'message.channel',
        ...(message.rootId !== undefined ? { rootId: message.rootId } : {}),
        subjectId: message.to,
        data: {
          messageId: message.id,
          channel: message.to,
          from: message.from,
          kind: message.kind,
          body: message.body,
          ...(message.threadId !== undefined ? { threadId: message.threadId } : {}),
          ...(message.meta !== undefined ? { meta: message.meta } : {}),
          createdAt: message.createdAt,
        },
      });
    }
    if (message.kind === 'question') {
      await journal.append({
        type: 'message.question',
        ...(message.rootId !== undefined ? { rootId: message.rootId } : {}),
        subjectId: message.to,
        data: {
          messageId: message.id,
          from: message.from,
          to: message.to,
          question: message.body,
          ...(message.options !== undefined ? { options: message.options } : {}),
          ...(message.threadId !== undefined ? { threadId: message.threadId } : {}),
          createdAt: message.createdAt,
        },
      });
    }
    if (hooks?.afterMessage !== undefined) {
      await hooks.afterMessage({ message });
    }
    return message;
  };

  const reply = async (messageId: MessageId, input: ReplyInput): Promise<CoordMessage> => {
    if (typeof input.answer !== 'string' || input.answer.trim() === '') {
      throw new CoordError('INVALID_STATE', 'answer is required');
    }
    assertBody(input.answer, 'answer');
    if (input.detail !== undefined && input.detail !== '') {
      assertBody(input.detail, 'detail');
    }
    const resolvedAt = now();
    const outcome = store.transaction(() => {
      const question = store.getMessage(messageId);
      if (question === null) {
        throw new CoordError('MESSAGE_NOT_FOUND', `no message '${messageId}'`);
      }
      if (question.kind !== 'question' && question.kind !== 'escalation') {
        throw new CoordError('INVALID_STATE', `message '${messageId}' is not answerable`);
      }
      if (question.status !== 'pending' && question.status !== 'delivered') {
        throw new CoordError('INVALID_STATE', `message '${messageId}' is already ${question.status}`);
      }
      if (!store.answerQuestion(question.id, input.answer, resolvedAt)) {
        throw new CoordError('INVALID_STATE', `message '${messageId}' was already answered`);
      }
      const answerMessage = store.insertMessage({
        id: newMessageId(),
        ...(question.rootId !== undefined ? { rootId: question.rootId } : {}),
        from: input.from ?? question.to,
        to: question.from,
        kind: 'answer',
        status: 'pending',
        body: input.detail ?? input.answer,
        answer: input.answer,
        replyToId: question.id,
        ...(question.threadId !== undefined ? { threadId: question.threadId } : {}),
        createdAt: resolvedAt,
        resolvedAt: null,
      });
      return { question, answerMessage };
    });

    await emitSent(outcome.answerMessage);
    await journal.append({
      type: 'message.answered',
      ...(outcome.question.rootId !== undefined ? { rootId: outcome.question.rootId } : {}),
      subjectId: outcome.question.from,
      data: {
        messageId: outcome.question.id,
        answerMessageId: outcome.answerMessage.id,
        answer: input.answer,
        ...(input.detail !== undefined ? { detail: input.detail } : {}),
        from: outcome.answerMessage.from,
        to: outcome.answerMessage.to,
        ...(outcome.question.threadId !== undefined ? { threadId: outcome.question.threadId } : {}),
        resolvedAt,
      },
    });
    return outcome.answerMessage;
  };

  const inbox = async (filter: InboxFilter): Promise<CoordMessage[]> => {
    return store.transaction(() => {
      const messages = store.listMessages({
        to: filter.to,
        ...(filter.rootId !== undefined ? { rootId: filter.rootId } : {}),
        ...(filter.afterSeq !== undefined ? { afterSeq: filter.afterSeq } : {}),
        ...(filter.status !== undefined ? { status: filter.status } : {}),
        ...(filter.kind !== undefined ? { kind: filter.kind } : {}),
        ...(filter.threadId !== undefined ? { threadId: filter.threadId } : {}),
        ...(filter.replyToId !== undefined ? { replyToId: filter.replyToId } : {}),
        ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
      });
      if (filter.markDelivered === true && messages.length > 0) {
        const pendingIds = new Set(
          messages
            .filter((m) => m.status === 'pending' && m.kind !== 'question' && m.kind !== 'escalation')
            .map((m) => m.id),
        );
        if (pendingIds.size > 0) {
          store.markMessagesDelivered([...pendingIds], filter.to);
          return messages.map((m) => (pendingIds.has(m.id) ? { ...m, status: 'delivered' as const } : m));
        }
      }
      return messages;
    });
  };

  const ack = async (ids: readonly MessageId[], recipient: Address): Promise<number> => {
    return store.markMessagesDelivered(ids, recipient);
  };

  const waitForMessage = async (input: WaitForMessageInput): Promise<CoordMessage | null> => {
    const startHead = await journal.head();
    let eventAfter = startHead;
    const messageAfter = input.afterSeq ?? 0;
    const startedAt = now();
    const deadline = input.timeoutMs !== undefined ? startedAt + Math.max(0, input.timeoutMs) : null;

    for (;;) {
      const existing = store.listMessages({
        to: input.to,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        afterSeq: messageAfter,
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        ...(input.replyToId !== undefined ? { replyToId: input.replyToId } : {}),
        limit: 1,
      });
      const first = existing[0];
      if (first !== undefined) return first;
      if (input.signal?.aborted) return null;
      if (deadline !== null && now() >= deadline) return null;

      const remaining = deadline !== null ? Math.max(0, deadline - now()) : undefined;
      const result = await journal.wait({
        afterSeq: eventAfter,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        types: ['message.sent'],
        subjectId: input.to,
        ...(remaining !== undefined ? { timeoutMs: remaining } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      });
      if (!result.settled) return null;
      eventAfter = Math.max(eventAfter, result.headSeq);
    }
  };

  const expire = async (messageId: MessageId): Promise<void> => {
    const message = store.getMessage(messageId);
    if (message === null) throw new CoordError('MESSAGE_NOT_FOUND', `no message '${messageId}'`);
    if (message.kind !== 'question' && message.kind !== 'escalation') {
      throw new CoordError('INVALID_STATE', `message '${messageId}' is not answerable`);
    }
    if (message.status === 'expired' || message.status === 'answered') return;
    if (store.expireQuestion(message.id, now())) {
      await journal.append({
        type: 'message.expired',
        ...(message.rootId !== undefined ? { rootId: message.rootId } : {}),
        subjectId: message.from,
        data: { messageId: message.id, expiredAt: now() },
      });
    }
  };

  return {
    send,
    reply,
    get: async (id) => store.getMessage(id),
    inbox,
    ack,
    waitForMessage,
    expire,
  };
}

export type { Address };
