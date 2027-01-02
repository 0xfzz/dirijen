/**
 * DIRECT — exercises `src/client/lib/mention-queue.ts` FIFO append/drain and
 * request-id allocation (delegated by `src/client/lib/composer-mention.ts`).
 *
 * State: `mentionItems` (0..2 ids), `nextRequestId` (1..3), `lastAction`,
 * `lastDrained` (0..2 ids).
 * Actions: `appendMention(id)`, `drainMentions()`, `allocateRequest()`.
 * Bounds: mention ids m1/m2, request ids 1..2, queue length cap 2 (guards).
 * Properties: draining returns exactly the prior queue in FIFO order and leaves
 * it empty; appending while under cap preserves prior order and grows by one;
 * request id allocation emits the current id and advances the counter by one;
 * queue length never exceeds the cap.
 * Exclusions: mention normalization (`composer-mention` test cases in
 * `client-b-client-stores.tla.ts`), listener notification, listener ordering,
 * UI insertion.
 *
 * @covers packages/web/src/client/lib/mention-queue.ts
 * @covers packages/web/src/client/lib/composer-mention.ts
 */
import { TLA } from 'tla-ts';
import {
  allocateMentionRequestId,
  appendMentionItem,
  drainMentionQueue,
  type MentionQueue,
} from '../src/client/lib/mention-queue.ts';

type MentionId = 'm1' | 'm2';

let mentionItems: MentionId[] = [];
let nextRequestId: 1 | 2 | 3 = 1;
let lastDrained: MentionId[] = [];
let lastAction = 'none' as 'none' | 'append_mention' | 'drain_mentions' | 'allocate_request';
let lastAllocated: 0 | 1 | 2 = 0;

export const appendMention = (id: MentionId) => {
  if (mentionItems.length >= 2) return;
  const queue: MentionQueue<MentionId> = { items: mentionItems };
  mentionItems = [...appendMentionItem(queue, id).items];
  lastAction = 'append_mention';
};

export const drainMentions = () => {
  const drained = drainMentionQueue({ items: mentionItems } as MentionQueue<MentionId>);
  lastDrained = [...drained.items];
  mentionItems = [];
  lastAction = 'drain_mentions';
};

export const allocateRequest = () => {
  if (nextRequestId > 2) return;
  const allocated = allocateMentionRequestId(nextRequestId);
  lastAllocated = allocated.id as 1 | 2;
  nextRequestId = allocated.nextId as 1 | 2 | 3;
  lastAction = 'allocate_request';
};

export const drainReturnsPriorQueueInOrder = TLA.always((before: { mentionItems: MentionId[] }) => {
  if (lastAction !== 'drain_mentions') return true;
  if (lastDrained.length !== before.mentionItems.length) return false;
  for (let i = 0; i < before.mentionItems.length; i += 1) {
    if (lastDrained[i] !== before.mentionItems[i]) return false;
  }
  return mentionItems.length === 0;
});

export const appendPreservesPriorOrder = TLA.always((before: { mentionItems: MentionId[] }) => {
  if (lastAction !== 'append_mention') return true;
  if (mentionItems.length !== before.mentionItems.length + 1) return false;
  for (let i = 0; i < before.mentionItems.length; i += 1) {
    if (mentionItems[i] !== before.mentionItems[i]) return false;
  }
  return true;
});

export const allocateAdvancesCounter = TLA.always((before: { nextRequestId: 1 | 2 | 3 }) => {
  if (lastAction !== 'allocate_request') return true;
  return lastAllocated === before.nextRequestId && nextRequestId === before.nextRequestId + 1;
});

export const mentionQueueBounded = () => mentionItems.length <= 2 && lastDrained.length <= 2;
