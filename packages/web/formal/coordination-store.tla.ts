/**
 * DIRECT — exercises `packages/web/src/client/coordination/store.ts`
 * (`applyCoordinationEvent`, `applyCoordinationRunSnapshot`,
 * `CoordinationRunStore.handlePluginEvent`, `parseCoordinationPluginEvent`)
 * for the run-scoped coordination store.
 *
 * State: `rootId` (`r1|r2|none`), `eventSeqs`, parallel `eventRoots`,
 * `headSeq`, `truncated`, last-add bookkeeping (`lastOp`, `lastEventSeq`,
 * `lastEventRoot`), `parseCase`/`caseHolds`, and direct
 * `behaviorCase`/`behaviorHolds` assertions.
 * Actions: choose root, add event with seq/root, check parse case, check
 * snapshot/root-filtering behavior case.
 * Bounds: sequences 1..3, roots r1/r2/none, at most 3 stored events.
 * Properties: stored event seqs are sorted and unique; headSeq is at least the
 * highest stored seq; stored events stay within the active root (events
 * without a root apply to any run); null root ignores all events; duplicate
 * seqs and mismatched roots leave the store unchanged; a fresh event is
 * inserted in sorted order and advances headSeq; small histories never set
 * `truncated`; snapshot reducer replaces events and resets headSeq when
 * switching roots while retaining max headSeq / merging events for the same
 * root; rootless events apply while mismatched roots are ignored in both the
 * reducer and store plugin-frame path; plugin event parsing rejects wrong
 * plugin ids, non-object data, and missing seq/type/ts while preserving
 * optional fields and defaulting non-object data to `{}`; canonical selectors
 * derive pending messages (sorted, question/escalation pending/delivered only),
 * per-address pending counts, child grouping, tone classes, and lineage maps
 * from the same snapshot/participant inputs consumed by the store and views.
 * Exclusions: 500/1000 event truncation limits (arrays are bounded to 3),
 * refresh debounce/event bridge subscriptions, React hooks, SSE transport,
 * view rendering.
 */

import type { PluginStreamItem } from '@dirijen/web-sdk';
import type {
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
} from '@dirijen/web-sdk/client';
import { TLA } from 'tla-ts';
import {
  isPendingMessage,
  pendingMessages,
  selectChildrenByParent,
  selectCoordinationLineage,
  selectPendingCountByAddress,
  toneClass,
} from '../src/client/coordination/selectors.ts';
import {
  applyCoordinationEvent,
  applyCoordinationRunSnapshot,
  type CoordinationRunClient,
  type CoordinationRunState,
  CoordinationRunStore,
  parseCoordinationPluginEvent,
} from '../src/client/coordination/store.ts';

type Root = 'r1' | 'r2' | 'none';
type ActiveRoot = 'r1' | 'r2' | 'none';
type Seq = 1 | 2 | 3;
type Op = 'none' | 'add' | 'set_root';
type ParseCase =
  | 'wrong_plugin'
  | 'data_array'
  | 'data_null'
  | 'data_string'
  | 'missing_seq'
  | 'missing_type'
  | 'missing_ts'
  | 'valid_minimal'
  | 'valid_full'
  | 'non_object_data_defaults'
  | 'wrong_field_types';
type BehaviorCase =
  | 'snapshot_switch_root'
  | 'snapshot_same_root_merge'
  | 'snapshot_same_root_max_head'
  | 'snapshot_null_root'
  | 'event_rootless_applies'
  | 'event_mismatch_ignored'
  | 'store_event_filtering'
  | 'canonical_selectors';

let rootId: ActiveRoot = 'r1';
let eventSeqs: Seq[] = [];
let eventRoots: Root[] = [];
let headSeq: 0 | 1 | 2 | 3 = 0;
let truncated = false;
let lastOp: Op = 'none';
let lastEventSeq: Seq = 1;
let lastEventRoot: Root = 'none';
let parseCase: ParseCase | 'none' = 'none';
let caseHolds = true;
let behaviorCase: BehaviorCase | 'none' = 'none';
let behaviorHolds = true;

const eventOf = (seq: Seq, root: Root): CoordJournalEventDto => ({
  seq,
  type: 'x',
  ...(root !== 'none' ? { rootId: root } : {}),
  data: {},
  ts: seq,
});

const stateWith = (
  root: ActiveRoot,
  events: readonly CoordJournalEventDto[],
  nextHeadSeq: number,
): CoordinationRunState => ({
  sessionId: 's1',
  rootId: root === 'none' ? null : root,
  run: null,
  selfParticipant: null,
  participants: [],
  messages: [],
  stateEntries: [],
  events: [...events],
  headSeq: nextHeadSeq,
  truncated: false,
  pendingAnswerCount: 0,
  loading: false,
  refreshing: false,
  hasLoaded: true,
  error: null,
});

const snapshotOf = (
  root: ActiveRoot,
  events: readonly CoordJournalEventDto[],
  snapshotHeadSeq: number,
): CoordinationRunSnapshot => ({
  sessionId: 's1',
  rootId: root === 'none' ? null : root,
  selfParticipant: null,
  participants: [],
  messages: [],
  stateEntries: [],
  events: [...events],
  headSeq: snapshotHeadSeq,
  truncated: false,
  pendingAnswerCount: 0,
});

const buildState = (): CoordinationRunState => {
  const events: CoordJournalEventDto[] = [];
  for (let i = 0; i < eventSeqs.length; i += 1) {
    const seq = eventSeqs[i];
    const root = eventRoots[i];
    if (seq !== undefined && root !== undefined) events.push(eventOf(seq, root));
  }
  return {
    sessionId: 's1',
    rootId: rootId === 'none' ? null : rootId,
    run: null,
    selfParticipant: null,
    participants: [],
    messages: [],
    stateEntries: [],
    events,
    headSeq,
    truncated,
    pendingAnswerCount: 0,
    loading: false,
    refreshing: false,
    hasLoaded: true,
    error: null,
  };
};

const sameSeqs = (a: readonly Seq[], b: readonly Seq[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const sameRoots = (a: readonly Root[], b: readonly Root[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const strictlyIncreasing = (seqs: readonly Seq[]): boolean => {
  for (let i = 1; i < seqs.length; i += 1) {
    const prev = seqs[i - 1];
    const next = seqs[i];
    if (prev === undefined || next === undefined || next <= prev) return false;
  }
  return true;
};

export const chooseRoot = (next: ActiveRoot) => {
  if (behaviorCase !== 'none') return;
  rootId = next;
  eventSeqs = [];
  eventRoots = [];
  headSeq = 0;
  truncated = false;
  lastOp = 'set_root';
};

export const addEvent = (seq: Seq, root: Root) => {
  if (behaviorCase !== 'none') return;
  lastOp = 'none';
  if (eventSeqs.length >= 3) return;
  const next = applyCoordinationEvent(buildState(), eventOf(seq, root));
  rootId = next.rootId === null ? 'none' : (next.rootId as ActiveRoot);
  const seqs: Seq[] = [];
  const roots: Root[] = [];
  for (const event of next.events) {
    seqs.push(event.seq as Seq);
    roots.push((event.rootId ?? 'none') as Root);
  }
  eventSeqs = seqs;
  eventRoots = roots;
  headSeq = next.headSeq as 0 | 1 | 2 | 3;
  truncated = next.truncated;
  lastOp = 'add';
  lastEventSeq = seq;
  lastEventRoot = root;
};

const streamItem = (pluginId: string, data: unknown): PluginStreamItem =>
  ({ pluginId, event: { data } }) as unknown as PluginStreamItem;

const evaluateParse = (id: ParseCase): boolean => {
  if (id === 'wrong_plugin')
    return parseCoordinationPluginEvent(streamItem('other', { seq: 1, type: 'x', ts: 1 })) === null;
  if (id === 'data_array') return parseCoordinationPluginEvent(streamItem('coordination', [1])) === null;
  if (id === 'data_null') return parseCoordinationPluginEvent(streamItem('coordination', null)) === null;
  if (id === 'data_string') return parseCoordinationPluginEvent(streamItem('coordination', 'x')) === null;
  if (id === 'missing_seq')
    return parseCoordinationPluginEvent(streamItem('coordination', { type: 'x', ts: 1 })) === null;
  if (id === 'missing_type')
    return parseCoordinationPluginEvent(streamItem('coordination', { seq: 1, ts: 1 })) === null;
  if (id === 'missing_ts')
    return parseCoordinationPluginEvent(streamItem('coordination', { seq: 1, type: 'x' })) === null;
  if (id === 'valid_minimal') {
    const parsed = parseCoordinationPluginEvent(streamItem('coordination', { seq: 1, type: 'x', ts: 2 }));
    return (
      parsed !== null &&
      parsed.seq === 1 &&
      parsed.type === 'x' &&
      parsed.ts === 2 &&
      Object.keys(parsed.data).length === 0
    );
  }
  if (id === 'valid_full') {
    const parsed = parseCoordinationPluginEvent(
      streamItem('coordination', { seq: 3, type: 'y', ts: 4, rootId: 'r1', subjectId: 'p1', data: { a: 1 } }),
    );
    return (
      parsed !== null &&
      parsed.seq === 3 &&
      parsed.type === 'y' &&
      parsed.ts === 4 &&
      parsed.rootId === 'r1' &&
      parsed.subjectId === 'p1' &&
      parsed.data['a'] === 1
    );
  }
  if (id === 'non_object_data_defaults') {
    const parsed = parseCoordinationPluginEvent(
      streamItem('coordination', { seq: 2, type: 'z', ts: 3, data: ['x'] }),
    );
    return parsed !== null && Object.keys(parsed.data).length === 0 && parsed.rootId === undefined;
  }
  return (
    parseCoordinationPluginEvent(streamItem('coordination', { seq: '1', type: 'x', ts: 1 })) === null &&
    parseCoordinationPluginEvent(streamItem('coordination', { seq: 1, type: 2, ts: 1 })) === null &&
    parseCoordinationPluginEvent(streamItem('coordination', { seq: 1, type: 'x', ts: '1' })) === null
  );
};

export const checkParseCase = (id: ParseCase) => {
  if (behaviorCase !== 'none') return;
  parseCase = id;
  caseHolds = evaluateParse(id);
};

const evaluateBehavior = async (id: BehaviorCase): Promise<boolean> => {
  if (id === 'snapshot_switch_root') {
    const before = stateWith('r1', [eventOf(1, 'r1'), eventOf(2, 'r1'), eventOf(3, 'r1')], 3);
    const next = applyCoordinationRunSnapshot(before, snapshotOf('r2', [eventOf(2, 'r2')], 1));
    return (
      next.rootId === 'r2' &&
      next.headSeq === 1 &&
      next.events.length === 1 &&
      next.events[0]?.seq === 2 &&
      next.events[0]?.rootId === 'r2' &&
      next.truncated === false
    );
  }
  if (id === 'snapshot_same_root_merge') {
    const before = stateWith('r1', [eventOf(1, 'r1')], 1);
    const next = applyCoordinationRunSnapshot(
      before,
      snapshotOf('r1', [eventOf(3, 'r1'), eventOf(2, 'r1')], 3),
    );
    return (
      next.rootId === 'r1' &&
      next.headSeq === 3 &&
      next.events.length === 3 &&
      next.events[0]?.seq === 1 &&
      next.events[1]?.seq === 2 &&
      next.events[2]?.seq === 3
    );
  }
  if (id === 'snapshot_same_root_max_head') {
    const before = stateWith('r1', [eventOf(1, 'r1'), eventOf(2, 'r1'), eventOf(3, 'r1')], 3);
    const next = applyCoordinationRunSnapshot(
      before,
      snapshotOf('r1', [eventOf(1, 'r1'), eventOf(2, 'r1')], 2),
    );
    return next.headSeq === 3 && next.events.length === 3 && next.events[2]?.seq === 3;
  }
  if (id === 'snapshot_null_root') {
    const before = stateWith('r1', [eventOf(1, 'r1')], 1);
    const next = applyCoordinationRunSnapshot(before, snapshotOf('none', [], 0));
    return next.rootId === null && next.headSeq === 0 && next.events.length === 0;
  }
  if (id === 'event_rootless_applies') {
    const before = stateWith('r1', [eventOf(1, 'r1')], 1);
    const next = applyCoordinationEvent(before, eventOf(2, 'none'));
    return (
      next.headSeq === 2 &&
      next.events.length === 2 &&
      next.events[1]?.seq === 2 &&
      next.events[1]?.rootId === undefined
    );
  }
  if (id === 'event_mismatch_ignored') {
    const before = stateWith('r1', [eventOf(1, 'r1')], 1);
    return applyCoordinationEvent(before, eventOf(2, 'r2')) === before;
  }
  if (id === 'canonical_selectors') {
    const messages = [
      {
        id: 'late',
        kind: 'question',
        status: 'pending',
        from: 'agent:p1',
        to: 'agent:p_root',
        createdAt: 20,
      },
      {
        id: 'early',
        kind: 'escalation',
        status: 'delivered',
        from: 'agent:p1',
        to: 'agent:p_root',
        createdAt: 10,
      },
      {
        id: 'answered',
        kind: 'question',
        status: 'answered',
        from: 'agent:p1',
        to: 'agent:p_root',
        createdAt: 5,
      },
      { id: 'notice', kind: 'notice', status: 'pending', from: 'agent:p1', to: 'channel:team', createdAt: 1 },
    ] as unknown as CoordMessageDto[];
    const pending = pendingMessages(messages);
    const counts = selectPendingCountByAddress(messages);
    const participants = [
      {
        id: 'p_root',
        address: 'agent:p_root',
        parentId: null,
        sessionId: 'ses_origin',
        rootId: 'r1',
        state: 'running',
      },
      {
        id: 'p1',
        address: 'agent:p1',
        parentId: 'p_root',
        sessionId: 'ses_1',
        rootId: 'r1',
        state: 'blocked',
      },
      { id: 'p2', address: 'agent:p2', parentId: 'p1', sessionId: null, rootId: 'r1', state: 'running' },
    ] as unknown as CoordParticipantDto[];
    const children = selectChildrenByParent(participants);
    const lineage = selectCoordinationLineage(participants);
    return (
      isPendingMessage(messages[0] as CoordMessageDto) &&
      !isPendingMessage(messages[2] as CoordMessageDto) &&
      !isPendingMessage(messages[3] as CoordMessageDto) &&
      pending.length === 2 &&
      pending[0]?.id === 'early' &&
      pending[1]?.id === 'late' &&
      counts.get('agent:p1') === 2 &&
      toneClass('success') === 'text-positive' &&
      toneClass('warning') === 'text-warning' &&
      children.get('p_root')?.length === 1 &&
      children.get('p1')?.length === 1 &&
      lineage.bySessionId.get('ses_1')?.parentSessionId === 'ses_origin' &&
      lineage.bySessionId.get('ses_1')?.pendingAsks === 1 &&
      lineage.parentSessionBySessionId.get('ses_1') === 'ses_origin' &&
      lineage.blockedByRootId.get('r1') === 1
    );
  }
  const client = {
    coordinationRun: async () => snapshotOf('r1', [eventOf(1, 'r1')], 1),
  } as unknown as CoordinationRunClient;
  const store = new CoordinationRunStore({
    sessionId: 's1',
    client,
    refreshDebounceMs: 0,
  });
  await store.load();
  if (store.getState().rootId !== 'r1') return false;
  const initial = store.getState();
  store.handlePluginEvent(streamItem('coordination', { seq: 3, type: 'x', rootId: 'r2', data: {}, ts: 3 }));
  const mismatchIgnored = store.getState() === initial;
  store.handlePluginEvent(streamItem('coordination', { seq: 2, type: 'x', data: {}, ts: 2 }));
  const afterRootless = store.getState();
  const rootlessApplied =
    afterRootless.events.length === 2 && afterRootless.events[1]?.seq === 2 && afterRootless.headSeq === 2;
  return rootlessApplied && mismatchIgnored;
};

export const checkBehaviorCase = async (id: BehaviorCase) => {
  if (behaviorCase !== 'none' || parseCase !== 'none' || lastOp !== 'none') return;
  behaviorCase = id;
  behaviorHolds = await evaluateBehavior(id);
};

export const eventsSortedUnique = () => strictlyIncreasing(eventSeqs);

export const eventRootsMatchLength = () => eventRoots.length === eventSeqs.length;

export const headSeqCoversEvents = () => {
  const last = eventSeqs[eventSeqs.length - 1];
  if (last === undefined) return headSeq === 0 || headSeq <= 3;
  return headSeq >= last && headSeq <= 3;
};

export const rootIsolation = () => {
  if (rootId === 'none') return eventSeqs.length === 0;
  for (const root of eventRoots) {
    if (root !== 'none' && root !== rootId) return false;
  }
  return true;
};

export const smallHistoryNeverTruncates = () => !truncated;

export const addEventFollowsRules = TLA.always(
  (before: { rootId: ActiveRoot; eventSeqs: Seq[]; eventRoots: Root[]; headSeq: 0 | 1 | 2 | 3 }) => {
    if (lastOp !== 'add') return true;
    const ignored =
      before.rootId === 'none' ||
      (lastEventRoot !== 'none' && lastEventRoot !== before.rootId) ||
      before.eventSeqs.includes(lastEventSeq);
    if (ignored) {
      return (
        sameSeqs(eventSeqs, before.eventSeqs) &&
        sameRoots(eventRoots, before.eventRoots) &&
        headSeq === before.headSeq
      );
    }
    if (eventSeqs.length !== before.eventSeqs.length + 1) return false;
    if (!eventSeqs.includes(lastEventSeq)) return false;
    if (!strictlyIncreasing(eventSeqs)) return false;
    return headSeq === Math.max(before.headSeq, lastEventSeq);
  },
);

export const parseCasesHold = () => parseCase === 'none' || caseHolds;

export const behaviorCasesHold = () => behaviorCase === 'none' || behaviorHolds;
