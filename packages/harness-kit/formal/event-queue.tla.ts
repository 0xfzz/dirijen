/**
 * MODELED — mirrors the queue state rules in
 * `packages/harness-kit/src/transport/event-queue.ts` (`push`, `shift`,
 * `close`, `fail`, waiter wakeups). The module statically imports `effect`;
 * TLA-ts rejects loading the Effect package because the generated program
 * exceeds its 2GB-heap size limit (and `Deferred` waiters are async), so the
 * queue/waiter lifecycle is abstracted here.
 *
 * State: `items`, `closed`, `failed` (including overflow).
 * Bounds: queue length 0..2; items `a|b`.
 * No constraints or symmetry reductions.
 * Exclusions: AbortSignal/Deferred wake mechanics, `next()` promise rejection payload.
 */
import { TLA } from 'tla-ts';

type Item = 'a' | 'b';

let items: Item[] = [];
let closed = false;
let failed = false;

export const push = (item: Item) => {
  if (closed || failed) return;
  if (items.length >= 2) {
    failed = true;
    return;
  }
  items = [...items, item];
};

export const shift = () => {
  if (items.length === 0) return;
  items = items.slice(1);
};

export const close = () => {
  if (closed) return;
  closed = true;
};

export const fail = () => {
  if (closed || failed) return;
  failed = true;
};

export const queueBounded = () => items.length >= 0 && items.length <= 2;

export const terminalFlagsNeverClear = TLA.always(
  (before: { closed: boolean; failed: boolean }) => (!before.closed || closed) && (!before.failed || failed),
);
