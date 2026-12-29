/**
 * Pure delivery policy: which messages wake their recipient and how a failed
 * wake backs off. No I/O, so the rules can be property-tested and model-checked.
 */

import type { CoordMessage, DeliveryState, MessageKind } from '../types.ts';

/** Sends allowed before a message is declared undeliverable (a busy recipient is queued, not a failure). */
export const MAX_DELIVERY_ATTEMPTS = 3;

/** Wait before attempt N+1 after N failures; the last entry is reused if attempts exceed the table. */
export const DELIVERY_BACKOFF_MS: readonly number[] = [2_000, 8_000];

/** Kinds that always wake a participant recipient. */
const WAKING_KINDS: ReadonlySet<MessageKind> = new Set(['question', 'escalation', 'answer', 'instruction']);

export interface WakeContext {
  /** Sender asked for inbox-only delivery (`wake: false`). */
  readonly inboxOnly?: boolean;
  /** The message announces a settlement; wakes unless the child opted out. */
  readonly lifecycle?: boolean;
  /** `wakeParentOnEvent: false` on the child whose event this is. */
  readonly parentOptedOut?: boolean;
}

/** Whether `message` should be tracked for delivery and wake its recipient. */
export function shouldWake(kind: MessageKind, context: WakeContext = {}): boolean {
  if (context.inboxOnly === true) return false;
  if (WAKING_KINDS.has(kind)) return true;
  if (context.lifecycle === true || kind === 'report') return context.parentOptedOut !== true;
  return false;
}

/** Delay before the next send after `attempts` failures, or `null` when attempts are spent. */
export function nextAttemptDelayMs(attempts: number): number | null {
  if (attempts >= MAX_DELIVERY_ATTEMPTS) return null;
  const index = Math.max(0, attempts - 1);
  return DELIVERY_BACKOFF_MS[Math.min(index, DELIVERY_BACKOFF_MS.length - 1)] ?? null;
}

const FORWARD: Readonly<Record<DeliveryState, readonly DeliveryState[]>> = {
  pending: ['sending', 'delivered', 'undeliverable'],
  sending: ['pending', 'delivered', 'undeliverable'],
  delivered: [],
  undeliverable: [],
};

/** Delivery states are terminal once `delivered` or `undeliverable`. */
export function canAdvanceDelivery(from: DeliveryState, to: DeliveryState): boolean {
  return FORWARD[from].includes(to);
}

/** A tracked message the dispatcher still owes the recipient. */
export function isDeliveryOutstanding(message: Pick<CoordMessage, 'deliveryState'>): boolean {
  return message.deliveryState === 'pending' || message.deliveryState === 'sending';
}
