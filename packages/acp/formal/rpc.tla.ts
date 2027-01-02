/**
 * MODELED — mirrors the pending-request registry rules in
 * `packages/acp/src/transport/rpc.ts` (`request`, `settle`, `rejectAll`,
 * `pendingCount`), which delegates waiting/latching to the shared
 * `@dirijen/harness-kit` JSON-RPC registry (modeled by
 * `harness-kit/formal/json-rpc-stdio.tla.ts`), including the terminal close
 * latch: once `rejectAll` runs on stdout EOF/child exit, later requests reject
 * immediately instead of entering a pending map nobody will drain. Direct
 * import is blocked by Effect + valibot/effect Schema: a temp `tla -frame`
 * probe bundling `rpc.ts` produced a >29.6M-character program exceeding
 * TLA-ts's 28.1M-character check limit at the 2 GB heap the binary runs with,
 * so the registry lifecycle is abstracted here.
 *
 * State: `pending`, `nextId`, `closed`, `lastRequest`.
 * Bounds: at most 2 in-flight requests; ids 0..3.
 * No constraints or symmetry reductions.
 * Exclusions: wire I/O, timeout/abort Effect waits, error taxonomy.
 *
 * @covers packages/acp/src/transport/rpc.ts
 *
 * Error formatting from a JSON-RPC error payload now goes through the shared
 * `replyErrorMessage` helper in `transport/protocol.ts` (modeled by
 * `protocol.tla.ts`); error taxonomy tags remain unchanged here.
 */
import { TLA } from 'tla-ts';

let pending = 0;
let nextId = 0;
let closed = false;
let lastRequest: 'none' | 'accepted' | 'rejected_closed' = 'none';

export const request = () => {
  if (closed) {
    lastRequest = 'rejected_closed';
    return;
  }
  if (pending >= 2 || nextId >= 3) return;
  nextId += 1;
  pending += 1;
  lastRequest = 'accepted';
};

export const settle = (matched: 'unknown' | 'known') => {
  if (matched === 'unknown' || pending === 0) return;
  pending -= 1;
};

export const rejectAll = () => {
  closed = true;
  pending = 0;
};

export const inFlightBounded = () => pending >= 0 && pending <= 2;

export const pendingNeverExceedsIds = () => pending <= nextId;

export const closedMeansNoPending = () => !closed || pending === 0;

export const rejectedAfterCloseLeavesNoPending = () =>
  lastRequest !== 'rejected_closed' || (closed && pending === 0);

export const closedNeverReopens = TLA.always((before: { closed: boolean }) => !before.closed || closed);

export const idsNeverDecrease = TLA.always((before: { nextId: number }) => nextId >= before.nextId);

export const closedStepNeverAllocatesOrAddsPending = TLA.always(
  (before: { closed: boolean; pending: number; nextId: number }) => {
    if (!closed) return true;
    if (!before.closed) return pending === 0;
    return pending === 0 && nextId === before.nextId;
  },
);
