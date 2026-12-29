/**
 * MODELED — mirrors `packages/runtime/src/sessions/session/queue.ts`
 * (`createPromptQueue`: `enqueue`, `drain`, `rejectSession`, `rejectAll` and
 * `sessions.ts`/`turn.ts` `onSettled` draining). Direct import is blocked:
 * `queue.ts` imports `effect`, whose bundled sources exceed TLA-ts's
 * program-size limit, and uses Effect `Queue`, so the FIFO is modeled over a
 * bounded array.
 *
 * State: `items` (queued `{session, id}` prompts, ≤2 total), per-session
 * `runningS1`/`runningS2`, and last-action records (`lastAction`, `lastSession`,
 * `lastPosition`, `lastEnqueued`, `lastDispatched`).
 * Bounds: sessions `s1|s2`; prompt ids `a|b` (may repeat within a session); queue
 * capacity 2 total, at most one waiting prompt per session; a drain outcome is
 * `dispatched|rejected`. A full-session enqueue is rejected without mutation.
 * Properties: a queued prompt never sits in a session whose turn is not
 * running; `prompt.queued` position equals that session's queue size; drain
 * takes that session's head (FIFO) and leaves other sessions untouched;
 * dispatched turns run the same session; a rejected dispatch clears the
 * session's remaining queue and leaves no turn running; enqueue appends at the
 * tail; rejectSession clears only its session.
 * Exclusions: Effect queue memory internals, promise settlement ordering,
 * timing of `onSettled`, bus event delivery.
 */

type SessionId = 's1' | 's2';
type ItemId = 'a' | 'b';
type Item = { session: SessionId; id: ItemId };
type DrainOutcome = 'dispatched' | 'rejected';
type ActionKind =
  | 'none'
  | 'start'
  | 'enqueue'
  | 'reject_full'
  | 'settle_empty'
  | 'settle_dispatch'
  | 'settle_reject'
  | 'reject_session'
  | 'reject_all';

let items: Item[] = [];
let runningS1 = false;
let runningS2 = false;
let lastAction: ActionKind = 'none';
let lastSession: SessionId | 'none' = 'none';
let lastPosition: 0 | 1 = 0;
let lastEnqueued: ItemId | 'none' = 'none';
let lastDispatched: ItemId | 'none' = 'none';

const isRunning = (session: SessionId): boolean => (session === 's1' ? runningS1 : runningS2);

const setRunning = (session: SessionId, next: boolean): void => {
  if (session === 's1') runningS1 = next;
  else runningS2 = next;
};

const countFor = (session: SessionId | 'none'): number => {
  if (session === 'none') return 0;
  let count = 0;
  for (const item of items) {
    if (item.session === session) count += 1;
  }
  return count;
};

const clearActionRecord = (): void => {
  lastAction = 'none';
  lastSession = 'none';
  lastPosition = 0;
  lastEnqueued = 'none';
  lastDispatched = 'none';
};

const sameItem = (a: Item, b: Item): boolean => a.session === b.session && a.id === b.id;

const sameQueue = (a: Item[], b: Item[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || !sameItem(left, right)) return false;
  }
  return true;
};

export const startTurn = (session: SessionId) => {
  if (isRunning(session)) return;
  clearActionRecord();
  setRunning(session, true);
  lastAction = 'start';
  lastSession = session;
};

export const enqueue = (session: SessionId, id: ItemId) => {
  if (!isRunning(session)) return;
  clearActionRecord();
  lastSession = session;
  if (countFor(session) >= 1) {
    lastAction = 'reject_full';
    return;
  }
  // Production appends accepted prompts (no (session,id) dedupe) only after
  // synchronously rejecting a full queue with typed INVALID_STATE.
  items = [...items, { session, id }];
  lastAction = 'enqueue';
  lastEnqueued = id;
  lastPosition = countFor(session) as 0 | 1;
};

export const turnSettled = (session: SessionId, outcome: DrainOutcome) => {
  if (!isRunning(session)) return;
  clearActionRecord();
  setRunning(session, false);
  lastSession = session;
  let head: Item | undefined;
  for (const item of items) {
    if (head === undefined && item.session === session) head = item;
  }
  if (head === undefined) {
    lastAction = 'settle_empty';
    lastDispatched = 'none';
    return;
  }
  const headId = head.id;
  items = items.filter((item) => !(item.session === session && item.id === headId));
  lastDispatched = headId;
  if (outcome === 'dispatched') {
    setRunning(session, true);
    lastAction = 'settle_dispatch';
  } else {
    items = items.filter((item) => item.session !== session);
    lastAction = 'settle_reject';
  }
};

export const rejectSession = (session: SessionId) => {
  clearActionRecord();
  items = items.filter((item) => item.session !== session);
  lastAction = 'reject_session';
  lastSession = session;
};

export const rejectAll = () => {
  clearActionRecord();
  items = [];
  lastAction = 'reject_all';
};

export const queueLengthBounded = () => items.length <= 2 && countFor('s1') <= 1 && countFor('s2') <= 1;

export const queuedSessionIsRunning = () => {
  for (const item of items) {
    if (!isRunning(item.session)) return false;
  }
  return true;
};

export const enqueueReportsSessionPosition = () => {
  if (lastAction !== 'enqueue') return true;
  return lastPosition === countFor(lastSession) && lastPosition === 1;
};

export const dispatchedTurnRunsSameSession = () => {
  if (lastAction === 'settle_dispatch') {
    return lastSession !== 'none' && isRunning(lastSession);
  }
  if (lastAction === 'settle_reject') {
    return lastSession !== 'none' && !isRunning(lastSession) && lastDispatched !== 'none';
  }
  return true;
};

export const rejectSessionClearsTarget = () => {
  if (lastAction !== 'reject_session') return true;
  return lastSession !== 'none' && countFor(lastSession) === 0;
};

export const rejectAllClearsQueue = () => lastAction !== 'reject_all' || items.length === 0;

/** @always */
export const drainTakesSessionHead = (before: { items: Item[] }) => {
  if (lastAction !== 'settle_dispatch' && lastAction !== 'settle_reject') return true;
  if (lastSession === 'none') return false;
  let head: Item | undefined;
  for (const item of before.items) {
    if (head === undefined && item.session === lastSession) head = item;
  }
  if (head === undefined) return lastDispatched === 'none';
  return lastDispatched === head.id;
};

/** @always */
export const drainLeavesOtherSessionsAndCleansRejectedSession = (before: { items: Item[] }) => {
  if (lastAction !== 'settle_dispatch' && lastAction !== 'settle_reject') return true;
  if (lastSession === 'none') return false;
  const expected =
    lastAction === 'settle_dispatch'
      ? before.items.filter((item) => !(item.session === lastSession && item.id === lastDispatched))
      : before.items.filter((item) => item.session !== lastSession);
  return sameQueue(items, expected);
};

/** @always */
export const enqueueAppendsAtTail = (before: { items: Item[] }) => {
  if (lastAction !== 'enqueue') return true;
  if (lastSession === 'none' || lastEnqueued === 'none') return false;
  if (items.length !== before.items.length + 1) return false;
  for (let i = 0; i < before.items.length; i += 1) {
    const prev = before.items[i];
    const current = items[i];
    if (prev === undefined || current === undefined || !sameItem(prev, current)) return false;
  }
  const tail = items[items.length - 1];
  return tail !== undefined && tail.session === lastSession && tail.id === lastEnqueued;
};

/** @always */
export const rejectSessionLeavesOtherQueuesAlone = (before: { items: Item[] }) => {
  if (lastAction !== 'reject_session') return true;
  if (lastSession === 'none') return false;
  const expected = before.items.filter((item) => item.session !== lastSession);
  return sameQueue(items, expected);
};

export const rejectedDispatchDoesNotStrandRemaining = () => {
  if (lastAction === 'reject_full') {
    return lastSession !== 'none' && countFor(lastSession) === 1;
  }
  if (lastAction !== 'settle_reject') return true;
  if (lastSession === 'none') return true;
  if (countFor(lastSession) === 0) return true;
  return isRunning(lastSession);
};
