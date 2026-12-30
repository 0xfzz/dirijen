/**
 * Messaging service: the one place that decides whether a message may be sent
 * and whether it wakes its recipient.
 *
 * It wraps the raw mailbox (storage, hooks, journal events) so the broker, the
 * recipes, plugins and settlement all get the same checks and the same wake
 * policy. The raw mailbox stays available to internals (attention bridge,
 * settlement) that must not trigger a wake of their own.
 */

import { isChannelAddress } from '../ids.ts';
import { assertSendable } from '../mailbox.ts';
import type { ParentWakeService } from '../parent-wake.ts';
import { isTerminalParticipantState } from '../participant/fsm.ts';
import { shouldWake } from '../policy/delivery.ts';
import type { CoordStore } from '../store.ts';
import { CoordError, type CoordMessage, type MailboxPort } from '../types.ts';

export interface MessagingOptions {
  readonly store: CoordStore;
  /** Storage-level mailbox; does no recipient check and never wakes. */
  readonly mailbox: MailboxPort;
  readonly wake: Pick<ParentWakeService, 'wakeForMessage'>;
  readonly now: () => number;
}

export function createMessaging(opts: MessagingOptions): MailboxPort {
  const { store, mailbox, wake } = opts;
  const { now } = opts;

  const canAcknowledge = (recipient: CoordMessage['to']): boolean => {
    if (isChannelAddress(recipient)) return true;
    const participant = store.getParticipantByAddress(recipient);
    return participant !== null && !isTerminalParticipantState(participant.state);
  };

  const markRead = (messages: readonly CoordMessage[], recipient: CoordMessage['to']): void => {
    if (!canAcknowledge(recipient)) return;
    const tracked = messages
      .filter((message) => message.to === recipient && message.deliveryState !== undefined)
      .map((message) => message.id);
    if (tracked.length > 0) store.markDeliveryDelivered(tracked, now());
  };

  const wakeIfOwed = (message: CoordMessage, inboxOnly: boolean): void => {
    if (message.deliveryState !== undefined) return; // an idempotent resend of mail already tracked
    const sender = store.getParticipantByAddress(message.from);
    const woken = shouldWake(message.kind, {
      inboxOnly,
      lifecycle: message.meta?.['lifecycle'] === true,
      parentOptedOut: message.kind === 'report' && sender?.wakeParentOnEvent === false,
    });
    if (woken) wake.wakeForMessage(message);
  };

  return {
    async send(input) {
      assertSendable(input);
      if (!isChannelAddress(input.to) && store.getParticipantByAddress(input.to) === null) {
        throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant at '${input.to}'`);
      }
      const message = await mailbox.send(input);
      wakeIfOwed(message, input.wake === false || isChannelAddress(input.to));
      return message;
    },
    async reply(messageId, input) {
      const asked = store.getMessage(messageId);
      const answer = await mailbox.reply(messageId, input);
      // An escalation's answer reaches the asker through the attention bridge, not a wake.
      wakeIfOwed(answer, asked?.kind === 'escalation');
      return answer;
    },
    get: (id) => mailbox.get(id),
    async inbox(filter) {
      const mayAcknowledge = filter.markDelivered === true && canAcknowledge(filter.to);
      const messages = await mailbox.inbox(
        filter.markDelivered === true && !mayAcknowledge ? { ...filter, markDelivered: false } : filter,
      );
      if (mayAcknowledge) markRead(messages, filter.to);
      return messages;
    },
    async ack(ids, recipient) {
      const eligible: CoordMessage[] = [];
      const seen = new Set<string>();
      if (!canAcknowledge(recipient)) return 0;
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const message = store.getMessage(id);
        if (
          message !== null &&
          message.to === recipient &&
          message.status === 'pending' &&
          message.kind !== 'question' &&
          message.kind !== 'escalation'
        ) {
          eligible.push(message);
        }
      }
      const changed = await mailbox.ack(
        eligible.map((message) => message.id),
        recipient,
      );
      markRead(eligible, recipient);
      return changed;
    },
    async waitForMessage(input) {
      // An uncorrelated wait means "what is new for me": skip mail already read.
      // A wait correlated to a reply must still match an answer a wake delivered first.
      const unreadOnly = input.afterSeq === undefined && input.replyToId === undefined;
      const message = await mailbox.waitForMessage({
        ...input,
        ...(unreadOnly && input.status === undefined ? { status: ['pending'] as const } : {}),
      });
      if (message !== null) markRead([message], input.to);
      return message;
    },
    expire: (id) => mailbox.expire(id),
  };
}
