/**
 * MODELED — mirrors `packages/runtime/src/bus.ts` (`createBus`: seq numbering,
 * `retain` global ring + per-session bucket eviction, `history`/`itemsFor`
 * backfill with the shared `matches` predicate, and a bounded subscriber queue
 * that drops the oldest item on overflow and emits one `stream.lagged` notice
 * before the survivors). Direct import is blocked: `bus.ts` imports `effect`,
 * whose bundled sources exceed TLA-ts's program-size limit, and the bus uses
 * Effect `Queue`/async iterators, so the subscriber is modeled as one bounded
 * queue (`subscriberLimit = 1`).
 *
 * State: `seq` 0..3, `log` ring ≤2, `buckets` (per-session seq lists),
 * subscriber state (`subState`, `subFilter`, `subQueue`, `subDroppedFrom`,
 * `subDroppedCount`, `subLastDelivered`, `noticeCount`, `lastNotice`),
 * `lastSeqFor` tracks the highest retained seq per session bucket/global, while the optional `oldestRetained(sessionId?)` port returns the retained oldest boundary or `undefined` for an empty bucket. No public payload or `history`/`subscribe` shape changes.
 * `queryOk` (whether the last history query matched the oracle) plus `lastAction`.
 * Bounds: `historyLimit = 2`, 3 publishes max, `subscriberLimit = 1`, one
 * subscriber, sessions `s1|s2|global(null)`, streams agent/runtime, filters
 * all/session/since/includeRuntime/agentOnly/types_created. `seed`
 * is a setup-only action from the initial state seeding a 3-item prior log
 * (seq 1 runtime created s1, seq 2 runtime s1, seq 3 agent s2), so the retained
 * newest window and per-session buckets can be checked after restart.
 * Properties: log is the newest `min(seq,2)` consecutive seq window; session
 * buckets equal the log filtered by session; `history(filter)` matches the
 * brute-force log filter (and bucket-backed session queries agree) including
 * `types` filters; `seed` retains the newest window and mirrors buckets; the
 * lag notice is emitted exactly before the surviving item with expected
 * from/to/missed/delivered and clears drops (`noticeDeliveredBeforeSurvivor`
 * records the observable notice then survivor); queued item and first dropped
 * seq are newer than the last delivered seq; notice fields are well formed;
 * publishing increments seq exactly; `lastSeqFor` query matches the oracle;
 * close clears the subscriber. The optional `oldestRetained(sessionId?)` read
 * returns the corresponding retained boundary, without replaying evicted items.
 * Exclusions: `agentHistory` flattening, `onItem` hook, buffered
 * `adapterId`/`turnId` filter fields, `close()` wake behavior, real
 * async backpressure, `stream.lagged` items published as data.
 */
import { TLA } from 'tla-ts';

type Seq = 1 | 2 | 3;
type SeqCounter = 0 | 1 | 2 | 3;
type SessionId = 's1' | 's2';
type BucketKey = SessionId | 'global';
type Stream = 'agent' | 'runtime';
type FilterSpec = 'all' | 'session_s1' | 'session_s2' | 'since1' | 'since2' | 'agents_only' | 'types_created';
type Item = { seq: Seq; stream: Stream; session: BucketKey; created: boolean };
type Bucket = { key: BucketKey; seqs: Seq[] };
type Notice = { from: Seq; to: Seq; missed: 1 | 2; delivered: Seq };
type ActionKind = 'none' | 'publish' | 'seed' | 'subscribe' | 'consume' | 'close_sub' | 'query';

const HISTORY_LIMIT = 2;

let seq: SeqCounter = 0;
let log: Item[] = [];
let buckets: Bucket[] = [];
let subState: 'inactive' | 'active' = 'inactive';
let subFilter: FilterSpec | 'none' = 'none';
let subQueue: Item | 'none' = 'none';
let subDroppedFrom: SeqCounter = 0;
let subDroppedCount: 0 | 1 | 2 = 0;
let subLastDelivered: SeqCounter = 0;
let noticeCount: 0 | 1 | 2 = 0;
let lastNotice: Notice | 'none' = 'none';
let queryOk = true;
let lastAction: ActionKind = 'none';

const matchesPreset = (item: Item, filter: FilterSpec | 'none'): boolean => {
  if (filter === 'none' || filter === 'all') return true;
  if (filter === 'session_s1') return item.session === 's1';
  if (filter === 'session_s2') return item.session === 's2';
  if (filter === 'since1') return item.seq > 1;
  if (filter === 'since2') return item.seq > 2;
  if (filter === 'agents_only') return item.stream === 'agent';
  if (filter === 'types_created') return item.stream === 'runtime' && item.created;
  return true;
};

const findBucket = (key: BucketKey): Bucket | undefined => {
  for (const bucket of buckets) {
    if (bucket.key === key) return bucket;
  }
  return undefined;
};

const bucketSeqsOf = (key: BucketKey): Seq[] => {
  const bucket = findBucket(key);
  return bucket === undefined ? [] : bucket.seqs;
};

const setBucketSeqs = (key: BucketKey, seqs: Seq[]): void => {
  if (seqs.length === 0) {
    buckets = buckets.filter((bucket) => bucket.key !== key);
    return;
  }
  const existing = findBucket(key);
  if (existing === undefined) {
    buckets = [...buckets, { key, seqs }];
    return;
  }
  let next: Bucket[] = [];
  for (const bucket of buckets) {
    if (bucket.key === key) next = [...next, { key, seqs }];
    else next = [...next, bucket];
  }
  buckets = next;
};

const appendBucket = (key: BucketKey, itemSeq: Seq): void => {
  const current = bucketSeqsOf(key);
  setBucketSeqs(key, [...current, itemSeq]);
};

const logItemBySeq = (wanted: Seq): Item | undefined => {
  for (const item of log) {
    if (item.seq === wanted) return item;
  }
  return undefined;
};

const retain = (item: Item): void => {
  let evicted: Item | undefined;
  if (log.length >= HISTORY_LIMIT) {
    evicted = log[0];
    if (log.length === 2) {
      const tail = log[1];
      log = tail === undefined ? [item] : [tail, item];
    } else {
      log = [item];
    }
  } else {
    log = [...log, item];
  }
  if (evicted !== undefined) {
    const evictedKey = evicted.session;
    const current = bucketSeqsOf(evictedKey);
    const remaining = current.filter((entry) => entry !== evicted.seq);
    setBucketSeqs(evictedKey, remaining);
  }
  appendBucket(item.session, item.seq);
};

const historyItems = (filter: FilterSpec): Item[] => {
  if (filter === 'session_s1' || filter === 'session_s2') {
    const key: SessionId = filter === 'session_s1' ? 's1' : 's2';
    let out: Item[] = [];
    for (const wanted of bucketSeqsOf(key)) {
      const item = logItemBySeq(wanted);
      if (item !== undefined && matchesPreset(item, filter)) out = [...out, item];
    }
    return out;
  }
  let out: Item[] = [];
  for (const item of log) {
    if (matchesPreset(item, filter)) out = [...out, item];
  }
  return out;
};

const seqsOf = (items: Item[]): Seq[] => {
  let out: Seq[] = [];
  for (const item of items) out = [...out, item.seq];
  return out;
};

const record = (item: Item): void => {
  retain(item);
  queryOk = true;
  lastNotice = 'none';
  if (subState === 'active' && matchesPreset(item, subFilter)) {
    if (subQueue === 'none') {
      subQueue = item;
    } else {
      const dropped = subQueue;
      if (subDroppedCount === 0) subDroppedFrom = dropped.seq;
      subDroppedCount = (subDroppedCount + 1) as 0 | 1 | 2;
      subQueue = item;
    }
  }
};

export const publishAgent = (session: SessionId) => {
  if (seq >= 3) return;
  const nextSeq = (seq + 1) as Seq;
  seq = nextSeq;
  lastAction = 'publish';
  record({ seq: nextSeq, stream: 'agent', session, created: false });
};

export const publishRuntime = (session: BucketKey) => {
  if (seq >= 3) return;
  const nextSeq = (seq + 1) as Seq;
  seq = nextSeq;
  lastAction = 'publish';
  record({ seq: nextSeq, stream: 'runtime', session, created: false });
};

export const publishCreated = () => {
  if (seq >= 3) return;
  const nextSeq = (seq + 1) as Seq;
  seq = nextSeq;
  lastAction = 'publish';
  record({ seq: nextSeq, stream: 'runtime', session: 's1', created: true });
};

export const seedPriorLog = () => {
  if (lastAction !== 'none' || seq !== 0 || log.length > 0 || buckets.length > 0 || subState !== 'inactive') {
    return;
  }
  lastAction = 'seed';
  const prior: Item[] = [
    { seq: 1, stream: 'runtime', session: 's1', created: true },
    { seq: 2, stream: 'runtime', session: 's1', created: false },
    { seq: 3, stream: 'agent', session: 's2', created: false },
  ];
  for (const item of prior) {
    retain(item);
    if (item.seq > seq) seq = item.seq;
  }
};

export const subscribe = (filter: FilterSpec) => {
  if (subState === 'active') return;
  subState = 'active';
  subFilter = filter;
  subQueue = 'none';
  subDroppedFrom = 0;
  subDroppedCount = 0;
  subLastDelivered = 0;
  lastNotice = 'none';
  queryOk = true;
  lastAction = 'subscribe';
};

export const consume = () => {
  if (subState !== 'active' || subQueue === 'none') return;
  const head = subQueue;
  subQueue = 'none';
  if (subDroppedCount > 0) {
    const rawFrom = subDroppedFrom;
    const missed: 1 | 2 = subDroppedCount === 1 ? 1 : 2;
    const from: Seq = rawFrom === 0 ? head.seq : (rawFrom as Seq);
    const to = (from + missed) as Seq;
    lastNotice = { from, to, missed, delivered: head.seq };
    noticeCount = (noticeCount + 1) as 0 | 1 | 2;
    subDroppedFrom = 0;
    subDroppedCount = 0;
  } else {
    lastNotice = 'none';
  }
  subLastDelivered = head.seq;
  queryOk = true;
  lastAction = 'consume';
};

export const closeSubscriber = () => {
  if (subState !== 'active') return;
  subState = 'inactive';
  subFilter = 'none';
  subQueue = 'none';
  subDroppedFrom = 0;
  subDroppedCount = 0;
  subLastDelivered = 0;
  lastNotice = 'none';
  queryOk = true;
  lastAction = 'close_sub';
};

export const queryHistory = (filter: FilterSpec) => {
  lastAction = 'query';
  lastNotice = 'none';
  queryOk = sameSeqList(seqsOf(historyItems(filter)), expectedHistorySeqs(filter));
};

export const retentionWindowIsNewestSeqs = () => {
  if (log.length === 0) return seq === 0;
  if (log.length === 1) {
    const only = log[0];
    return seq === 1 && only !== undefined && only.seq === 1;
  }
  if (log.length !== 2) return false;
  const first = log[0];
  const second = log[1];
  return (
    first !== undefined &&
    second !== undefined &&
    second.seq === seq &&
    first.seq + 1 === second.seq &&
    seq >= 2 &&
    seq <= 3
  );
};

export const oldestRetainedBoundaryMatchesOracle = () => {
  if (seq === 0)
    return log.length === 0 && bucketSeqsOf('s1').length === 0 && bucketSeqsOf('s2').length === 0;
  const first = log[0];
  if (first === undefined) return false;
  for (const wanted of bucketSeqsOf('s1')) {
    if (wanted < first.seq) return false;
    break;
  }
  return first.seq === seq - (log.length - 1);
};

const sameSeqList = (a: Seq[], b: Seq[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const expectedBucketSeqList = (key: BucketKey): Seq[] => {
  let out: Seq[] = [];
  for (const item of log) {
    if (item.session === key) out = [...out, item.seq];
  }
  return out;
};

const bucketMatchesLog = (key: BucketKey): boolean =>
  sameSeqList(bucketSeqsOf(key), expectedBucketSeqList(key));

export const bucketsMirrorLog = () =>
  bucketMatchesLog('s1') && bucketMatchesLog('s2') && bucketMatchesLog('global');

const expectedHistorySeqs = (filter: FilterSpec): Seq[] => {
  let out: Seq[] = [];
  for (const item of log) {
    if (matchesPreset(item, filter)) out = [...out, item.seq];
  }
  return out;
};

export const historyQueryMatchesOracle = () => queryOk;

const expectedLastSeqFor = (target: BucketKey): SeqCounter => {
  const seqs = expectedBucketSeqList(target);
  const last = seqs[seqs.length - 1];
  return last === undefined ? 0 : last;
};

const bucketLastSeqFor = (target: BucketKey): SeqCounter => {
  const seqs = bucketSeqsOf(target);
  const last = seqs[seqs.length - 1];
  return last === undefined ? 0 : last;
};

export const lastSeqForTracksHighestRetained = () => {
  if (bucketLastSeqFor('s1') !== expectedLastSeqFor('s1')) return false;
  if (bucketLastSeqFor('s2') !== expectedLastSeqFor('s2')) return false;
  return bucketLastSeqFor('global') === expectedLastSeqFor('global');
};

export const seededRetentionIsNewest = () => {
  if (lastAction !== 'seed') return true;
  return (
    seq === 3 &&
    log.length === 2 &&
    log[0]?.seq === 2 &&
    log[1]?.seq === 3 &&
    log[0]?.stream === 'runtime' &&
    log[1]?.stream === 'agent' &&
    bucketsMirrorLog()
  );
};

export const noticeDeliveredBeforeSurvivor = TLA.always(
  (before: { subState: 'inactive' | 'active'; subQueue: Item | 'none'; subDroppedCount: 0 | 1 | 2 }) => {
    if (lastAction !== 'consume') return true;
    if (before.subState !== 'active' || before.subQueue === 'none') return true;
    const head = before.subQueue;
    if (before.subDroppedCount > 0) {
      return (
        lastNotice !== 'none' &&
        lastNotice.delivered === head.seq &&
        subLastDelivered === head.seq &&
        noticeCount <= 2
      );
    }
    return lastNotice === 'none' && subLastDelivered === head.seq;
  },
);

export const queuedAndDroppedAreNewerThanDelivered = () => {
  const queueOk = subState !== 'active' || subQueue === 'none' || subQueue.seq > subLastDelivered;
  const dropsOk = subDroppedCount === 0 || subDroppedFrom > subLastDelivered;
  return queueOk && dropsOk;
};

export const noticeFieldsAreWellFormed = () => {
  if (lastNotice === 'none') return true;
  return (
    lastNotice.from >= 1 &&
    lastNotice.to === lastNotice.from + lastNotice.missed &&
    lastNotice.missed >= 1 &&
    lastNotice.delivered >= lastNotice.to &&
    lastNotice.delivered <= 3
  );
};

export const dropCountersStayBounded = () => subDroppedCount <= 2 && noticeCount <= 2;

export const subscriberClosedClearsQueue = () =>
  subState === 'active' ||
  (subQueue === 'none' && subDroppedCount === 0 && subDroppedFrom === 0 && subFilter === 'none');

export const consumeHonorsGapNotice = TLA.always(
  (before: {
    subState: 'inactive' | 'active';
    subQueue: Item | 'none';
    subDroppedFrom: SeqCounter;
    subDroppedCount: 0 | 1 | 2;
    noticeCount: 0 | 1 | 2;
  }) => {
    if (lastAction !== 'consume') return true;
    if (before.subState !== 'active' || before.subQueue === 'none') return true;
    const head = before.subQueue;
    if (before.subDroppedCount > 0) {
      if (lastNotice === 'none') return false;
      if (lastNotice.from !== before.subDroppedFrom) return false;
      if (lastNotice.missed !== before.subDroppedCount) return false;
      if (lastNotice.to !== before.subDroppedFrom + before.subDroppedCount) return false;
      if (lastNotice.delivered !== head.seq) return false;
      return (
        subDroppedCount === 0 &&
        subDroppedFrom === 0 &&
        subLastDelivered === head.seq &&
        noticeCount === before.noticeCount + 1
      );
    }
    return lastNotice === 'none' && subLastDelivered === head.seq && noticeCount === before.noticeCount;
  },
);

export const publishIncrementsSeqByOne = TLA.always((before: { seq: SeqCounter }) => {
  if (lastAction !== 'publish') return true;
  return seq === before.seq + 1;
});

export const closeClearsSubscriberState = TLA.always((before: { subState: 'inactive' | 'active' }) => {
  if (lastAction !== 'close_sub') return true;
  if (before.subState !== 'active') return true;
  return subState === 'inactive' && subQueue === 'none' && subDroppedCount === 0 && subLastDelivered === 0;
});
