/**
 * MODELED — mirrors the SSE delta coalescing rules in
 * `packages/web/src/server/routes/events.ts`:
 *   - `isCoalescableDelta` (only agent `text.delta` / `thinking.delta` buffer)
 *   - `SseDeltaCoalescer` (`push`, `flushSession`, `flushAll`, `clear`,
 *     `pendingCount`, one shared window timer arm/disarm)
 *   - route `shouldCoalesce`: `ready && (subscriberCount() > 1 ||
 *     deltaArrivalTimes.length >= 25)`
 *   - `mergeCoalescedDeltaFrames` (consecutive same-turn/type/agent/session
 *     deltas fold to one frame with concatenated text and the LAST seq/at)
 * Directly importing `events.ts` fails because the compiled Effect graph
 * exceeds TLA-ts's ~28M-character spec heap budget, so the coalescer state
 * machine is replicated here with the same guards and branch order. The pure
 * merge rules live in `src/server/routes/sse-frames.ts` and are imported
 * directly from production.
 *
 * State: `ready`, `subscribers` (1|2), `flood` (deltaArrivalTimes >= 25),
 * `buckets` (per-session pending frames in Map insertion order), `timerArmed`,
 * `pushed`/`emitted`/`dropped` frame logs, `steps`.
 * Bounds: session `s1|s2`, seq `1|2|3`, turn `t1|t2`, frame kinds text/thinking/
 * terminal/runtime via 8 push presets; at most 3 state-changing coalescer
 * actions. Initial predicate models a post-backfill connection (`ready=true`,
 * 2 subscribers, no flood); `join`/`leave`/`toggleFlood` model the route's
 * external predicate inputs and do not consume the action budget. The
 * `ready=false` gate takes the same immediate-publish branch as
 * `subscribers=1 && flood=false` and is covered by that state.
 * Merge fixtures construct production `StreamItem` frames including
 * `adapterId`, `parentSessionId`, `turnId`, and `agentId` variations.
 * No constraints or symmetry reductions.
 * Properties: coalescer timer/accounting/order invariants above, plus direct
 * production merge checks for same-run folding, distinct turns/types/sessions,
 * distinct agents/adapters/parents, non-delta order, and empty/single identity.
 * Exclusions: wire byte encoding/frame cache (merge tests pass no encoder and
 * check semantic frames), route history/backfill buffering (separate
 * `events-stream.tla.ts`), hook `events.onPublish`, fan-out to SSE subscriber
 * sockets, real timers.
 */
import type { StreamItem } from '@dirijen/web-sdk';
import { mergeDeltaFrames, type PendingSseFrame } from '../src/server/routes/sse-frames.ts';

type SessionId = 's1' | 's2';
type Seq = 1 | 2 | 3;
type TurnId = 'turn_1' | 'turn_2';
type FrameKind = 'text' | 'thinking' | 'terminal' | 'runtime';

interface Frame {
  session: SessionId;
  seq: Seq;
  kind: FrameKind;
  turn: TurnId;
  text: string;
}

type PushPreset =
  | 'text_s1_1_t1'
  | 'text_s1_2_t1'
  | 'thinking_s1_3_t1'
  | 'text_s1_1_t2'
  | 'text_s2_1_t1'
  | 'terminal_s1_3_t1'
  | 'runtime_s2_2_t1'
  | 'text_s2_2_t1';

interface Bucket {
  session: SessionId;
  frames: Frame[];
}

const ready = true;
let subscribers: 1 | 2 = 2;
let flood = false;
let buckets: Bucket[] = [];
let timerArmed = false;
let pushed: Frame[] = [];
let emitted: Frame[] = [];
let dropped: Frame[] = [];
let steps = 0;

const frameFor = (preset: PushPreset): Frame => {
  if (preset === 'text_s1_1_t1') return { session: 's1', seq: 1, kind: 'text', turn: 'turn_1', text: 'a' };
  if (preset === 'text_s1_2_t1') return { session: 's1', seq: 2, kind: 'text', turn: 'turn_1', text: 'b' };
  if (preset === 'thinking_s1_3_t1') {
    return { session: 's1', seq: 3, kind: 'thinking', turn: 'turn_1', text: 'c' };
  }
  if (preset === 'text_s1_1_t2') return { session: 's1', seq: 1, kind: 'text', turn: 'turn_2', text: 'a' };
  if (preset === 'text_s2_1_t1') return { session: 's2', seq: 1, kind: 'text', turn: 'turn_1', text: 'a' };
  if (preset === 'terminal_s1_3_t1') {
    return { session: 's1', seq: 3, kind: 'terminal', turn: 'turn_1', text: '' };
  }
  if (preset === 'runtime_s2_2_t1') {
    return { session: 's2', seq: 2, kind: 'runtime', turn: 'turn_1', text: '' };
  }
  return { session: 's2', seq: 2, kind: 'text', turn: 'turn_1', text: 'b' };
};

const isDelta = (frame: Frame): boolean => frame.kind === 'text' || frame.kind === 'thinking';
const shouldCoalesce = (): boolean => ready && (subscribers > 1 || flood);

const sink = (frames: Frame[]): void => {
  emitted = [...emitted, ...frames];
};

const bucketFor = (session: SessionId): Bucket | undefined => {
  for (const bucket of buckets) {
    if (bucket.session === session) return bucket;
  }
  return undefined;
};

const flushBucket = (session: SessionId): void => {
  const bucket = bucketFor(session);
  if (bucket === undefined) return;
  buckets = buckets.filter((entry) => entry.session !== session);
  if (buckets.length === 0) timerArmed = false;
  sink(bucket.frames);
};

const flushEveryBucket = (): void => {
  const keys = buckets.map((bucket) => bucket.session);
  for (const key of keys) flushBucket(key);
};

export const join = () => {
  if (subscribers === 2) return;
  subscribers = 2;
};

export const leave = () => {
  if (subscribers === 1) return;
  subscribers = 1;
};

export const toggleFlood = () => {
  flood = !flood;
};

export const push = (preset: PushPreset) => {
  if (steps >= 3) return;
  steps += 1;
  const frame = frameFor(preset);
  pushed = [...pushed, frame];
  if (isDelta(frame) && shouldCoalesce()) {
    const existing = bucketFor(frame.session);
    if (existing === undefined) {
      buckets = [...buckets, { session: frame.session, frames: [frame] }];
    } else {
      buckets = buckets.map((bucket) =>
        bucket.session === frame.session
          ? { session: bucket.session, frames: [...bucket.frames, frame] }
          : bucket,
      );
    }
    if (!timerArmed) timerArmed = true;
    return;
  }
  // Any immediate frame must not overtake an older pending batch for its session.
  flushBucket(frame.session);
  sink([frame]);
};

export const flushSession = (session: SessionId) => {
  if (steps >= 3) return;
  if (bucketFor(session) === undefined) return;
  steps += 1;
  flushBucket(session);
};

export const flushAll = () => {
  if (steps >= 3) return;
  if (buckets.length === 0) return;
  steps += 1;
  flushEveryBucket();
};

export const clear = () => {
  if (steps >= 3) return;
  if (buckets.length === 0 && !timerArmed) return;
  steps += 1;
  for (const bucket of buckets) {
    dropped = [...dropped, ...bucket.frames];
  }
  buckets = [];
  timerArmed = false;
};

export const fireTimer = () => {
  if (steps >= 3) return;
  if (!timerArmed) return;
  steps += 1;
  timerArmed = false;
  flushEveryBucket();
};

const pendingFrames = (): Frame[] => {
  const out: Frame[] = [];
  for (const bucket of buckets) {
    for (const frame of bucket.frames) out.push(frame);
  }
  return out;
};

const pendingCount = (): number => {
  let count = 0;
  for (const bucket of buckets) count += bucket.frames.length;
  return count;
};

const sameFrame = (a: Frame, b: Frame): boolean =>
  a.session === b.session && a.seq === b.seq && a.kind === b.kind && a.turn === b.turn && a.text === b.text;

const framesEqual = (a: Frame[], b: Frame[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || !sameFrame(left, right)) return false;
  }
  return true;
};

const filterSession = (frames: Frame[], session: SessionId): Frame[] => {
  const out: Frame[] = [];
  for (const frame of frames) {
    if (frame.session === session) out.push(frame);
  }
  return out;
};

export const timerMatchesPending = () => timerArmed === pendingCount() > 0;

export const onlyDeltasAreBuffered = () => {
  for (const bucket of buckets) {
    for (const frame of bucket.frames) {
      if (!isDelta(frame)) return false;
    }
  }
  return true;
};

export const everyFrameIsAccountedFor = () => {
  const all = [...emitted, ...dropped, ...pendingFrames()];
  if (pushed.length !== all.length) return false;
  for (let i = 0; i < pushed.length; i += 1) {
    const target = pushed[i];
    if (target === undefined) return false;
    let pushedCount = 0;
    let accounted = 0;
    for (const frame of pushed) if (sameFrame(frame, target)) pushedCount += 1;
    for (const frame of all) if (sameFrame(frame, target)) accounted += 1;
    if (pushedCount !== accounted) return false;
  }
  return true;
};

const withoutDropped = (frames: Frame[], droppedFrames: Frame[]): Frame[] => {
  const remainingDropped = [...droppedFrames];
  const out: Frame[] = [];
  for (const frame of frames) {
    const droppedIndex = remainingDropped.findIndex((entry) => sameFrame(entry, frame));
    if (droppedIndex >= 0) remainingDropped.splice(droppedIndex, 1);
    else out.push(frame);
  }
  return out;
};

export const perSessionOrderIsPreserved = () => {
  const sessions: SessionId[] = ['s1', 's2'];
  for (const session of sessions) {
    const ordered = [...filterSession(emitted, session), ...filterSession(pendingFrames(), session)];
    const survivingPushed = filterSession(withoutDropped(pushed, dropped), session);
    if (!framesEqual(survivingPushed, ordered)) return false;
  }
  return true;
};

type MergeFields = {
  readonly session?: SessionId;
  readonly seq?: Seq;
  readonly turn?: TurnId;
  readonly adapterId?: string;
  readonly parentSessionId?: string | null;
  readonly agentId?: string;
  readonly kind?: 'text' | 'thinking';
};

const pendingFrame = (preset: PushPreset, eventId: string, fields?: MergeFields): PendingSseFrame => {
  const base = frameFor(preset);
  const kind = fields?.kind ?? base.kind;
  const deltaKind = kind === 'thinking' ? 'thinking' : 'text';
  const baseEvent =
    kind === 'text' || kind === 'thinking'
      ? {
          type: `${deltaKind}.delta`,
          text: base.text,
          ...(fields?.agentId !== undefined ? { agentId: fields.agentId } : {}),
        }
      : { type: 'turn.completed', stopReason: 'end_turn' };
  const item = {
    stream: 'agent',
    seq: fields?.seq ?? base.seq,
    at: base.seq,
    sessionId: fields?.session ?? base.session,
    adapterId: fields?.adapterId ?? 'a1',
    parentSessionId: fields?.parentSessionId !== undefined ? fields.parentSessionId : null,
    turnId: fields?.turn ?? base.turn,
    event: baseEvent,
  } as unknown as StreamItem;
  return { item, eventId };
};

const deltaKindOf = (frame: PendingSseFrame): string => {
  const event = frame.item.stream === 'agent' ? frame.item.event : undefined;
  return event !== undefined && (event.type === 'text.delta' || event.type === 'thinking.delta')
    ? event.type
    : String(event?.type ?? '');
};

const deltaTextOf = (frame: PendingSseFrame): string => {
  const event = frame.item.stream === 'agent' ? frame.item.event : undefined;
  return event !== undefined && (event.type === 'text.delta' || event.type === 'thinking.delta')
    ? event.text
    : '';
};

export const mergeFoldsSameRunAndKeepsLastSeq = () => {
  const out = mergeDeltaFrames([
    pendingFrame('text_s1_1_t1', '1'),
    pendingFrame('text_s1_2_t1', '2'),
    pendingFrame('thinking_s1_3_t1', '3'),
  ]);
  if (out.length !== 2) return false;
  const first = out[0];
  const second = out[1];
  return (
    first !== undefined &&
    first.eventId === '2' &&
    first.item.seq === 2 &&
    deltaKindOf(first) === 'text.delta' &&
    deltaTextOf(first) === 'ab' &&
    second !== undefined &&
    second.eventId === '3' &&
    deltaKindOf(second) === 'thinking.delta' &&
    deltaTextOf(second) === 'c'
  );
};

export const mergeKeepsDistinctTurnsAndNonDeltasInOrder = () => {
  const out = mergeDeltaFrames([
    pendingFrame('text_s1_1_t1', '1'),
    pendingFrame('text_s1_1_t2', '2'),
    pendingFrame('terminal_s1_3_t1', '3'),
    pendingFrame('text_s1_2_t1', '4'),
    pendingFrame('text_s1_1_t1', '5'),
  ]);
  if (out.length !== 4) return false;
  const ids = out.map((entry) => entry.eventId);
  const position3 = out[2];
  return ids.join(',') === '1,2,3,5' && position3 !== undefined && position3.eventId === '3';
};

export const mergeKeepsCrossSessionDeltasSeparate = () => {
  const out = mergeDeltaFrames([
    pendingFrame('text_s1_1_t1', '1'),
    pendingFrame('text_s2_1_t1', '2'),
    pendingFrame('text_s2_2_t1', '3'),
  ]);
  if (out.length !== 2) return false;
  const first = out[0];
  const second = out[1];
  return (
    first !== undefined &&
    first.eventId === '1' &&
    second !== undefined &&
    second.eventId === '3' &&
    second.item.sessionId === 's2' &&
    deltaTextOf(second) === 'ab'
  );
};

export const mergeDoesNotMergeThinkingWithText = () => {
  const out = mergeDeltaFrames([pendingFrame('text_s1_1_t1', '1'), pendingFrame('thinking_s1_3_t1', '2')]);
  if (out.length !== 2) return false;
  const first = out[0];
  const second = out[1];
  return (
    first !== undefined &&
    second !== undefined &&
    first.eventId === '1' &&
    second.eventId === '2' &&
    deltaKindOf(first) !== deltaKindOf(second)
  );
};

export const mergeKeepsDistinctAgentsAdaptersAndParentsSeparate = () => {
  const out = mergeDeltaFrames([
    pendingFrame('text_s1_1_t1', '1'),
    pendingFrame('text_s1_2_t1', '2', { agentId: 'sub1' }),
    pendingFrame('text_s1_1_t1', '3', { adapterId: 'a2' }),
    pendingFrame('text_s1_1_t1', '4', { parentSessionId: 'parent2' }),
  ]);
  if (out.length !== 4) return false;
  const text = out.map((entry) => deltaTextOf(entry)).join('');
  const ids = out.map((entry) => entry.eventId).join(',');
  return ids === '1,2,3,4' && text === 'abaa';
};

export const mergeIdentityForEmptyAndSingleton = () => {
  const empty = mergeDeltaFrames([]);
  const single = mergeDeltaFrames([pendingFrame('text_s1_1_t1', '1')]);
  const out = single[0];
  return empty.length === 0 && single.length === 1 && out !== undefined && out.eventId === '1';
};
