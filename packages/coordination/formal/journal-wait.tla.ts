/**
 * MODELED — mirrors the wait-barrier rules in `packages/coordination/src/journal.ts`
 * (`effectiveSubjectIds`, `matchesFilter`, `matchesWaitFilter`,
 * `isBarrierSatisfied`, `replayWait`, `wait`, `close`, `deliverOne`). Direct
 * import is blocked: `journal.ts` imports `effect`, whose bundled sources
 * exceed TLA-ts's program-size limit, and the module depends on Effect
 * `Deferred`/`Clock` fibers and a SQL event store; the waiter lifecycle and
 * replay filter are replicated here with the same predicates.
 *
 * State: `events` (bounded event log), `phase`
 * (`idle|waiting|resolved|unresolved|closed`), `waitPreset`
 * (`any_s1_r1|all_s1s2_r1|quorum2_s1s2_r1|all_types_work_s1s2_r1|
 * interrupt_s1s2_r1|root2_all_s1s2_r1|all_s2_r1`), `afterSeq` (0..2),
 * `returnedCount` (0..2).
 * Actions: `appendEvent(type, rootId, subjectId)`, `startWait(preset,
 * afterSeq)`, `timeoutOrAbort`, `close`.
 * Bounds: at most 2 events; event types `work|question`; roots `r1|r2`;
 * subjects `s1|s2|none`; presets cover single-subject, `any`, `all`, quorum 2,
 * type filtering, interrupts, and root filtering; one waiter at a time.
 * No constraints or symmetry reductions.
 * Exclusions: SQL transaction/retention, Effect Clock/Deferred mechanics,
 * AbortSignal listener cleanup, multiple concurrent waiters/subscribers,
 * waiter notification queue ordering, `headSeq`/`truncated` metadata, event
 * type validation (`assertEventType`).
 */
import type { WaitInput } from '../src/types.ts';

type EventType = 'work' | 'question';
type RootId = 'r1' | 'r2';
type EventSubject = 's1' | 's2' | 'none';
type WaitPreset =
  | 'any_s1_r1'
  | 'all_s1s2_r1'
  | 'quorum2_s1s2_r1'
  | 'all_types_work_s1s2_r1'
  | 'interrupt_s1s2_r1'
  | 'root2_all_s1s2_r1'
  | 'all_s2_r1';
type Phase = 'idle' | 'waiting' | 'resolved' | 'unresolved' | 'closed';
type ReturnedCount = 0 | 1 | 2;

interface Event {
  readonly seq: number;
  readonly type: EventType;
  readonly rootId: RootId;
  readonly subjectId: EventSubject;
}

interface WaitConfig {
  readonly mode: WaitInput['mode'] | undefined;
  readonly subjects: readonly EventSubject[];
  readonly rootId: RootId;
  readonly types: readonly EventType[] | undefined;
  readonly interruptTypes: readonly EventType[];
}

let events: Event[] = [];
let phase: Phase = 'idle';
let waitPreset: WaitPreset = 'any_s1_r1';
let afterSeq: ReturnedCount = 0;
let returnedCount: ReturnedCount = 0;

const configFor = (preset: WaitPreset): WaitConfig => {
  if (preset === 'all_s1s2_r1') {
    return { mode: 'all', subjects: ['s1', 's2'], rootId: 'r1', types: undefined, interruptTypes: [] };
  }
  if (preset === 'quorum2_s1s2_r1') {
    return {
      mode: { quorum: 2 },
      subjects: ['s1', 's2'],
      rootId: 'r1',
      types: undefined,
      interruptTypes: [],
    };
  }
  if (preset === 'all_types_work_s1s2_r1') {
    return {
      mode: 'all',
      subjects: ['s1', 's2'],
      rootId: 'r1',
      types: ['work'],
      interruptTypes: [],
    };
  }
  if (preset === 'interrupt_s1s2_r1') {
    return {
      mode: 'all',
      subjects: ['s1', 's2'],
      rootId: 'r1',
      types: ['work'],
      interruptTypes: ['question'],
    };
  }
  if (preset === 'root2_all_s1s2_r1') {
    return { mode: 'all', subjects: ['s1', 's2'], rootId: 'r2', types: undefined, interruptTypes: [] };
  }
  if (preset === 'all_s2_r1') {
    return { mode: 'all', subjects: ['s2'], rootId: 'r1', types: undefined, interruptTypes: [] };
  }
  return { mode: 'any', subjects: ['s1'], rootId: 'r1', types: undefined, interruptTypes: [] };
};

const matchesFilter = (event: Event, config: WaitConfig): boolean => {
  if (event.rootId !== config.rootId) return false;
  if (config.types !== undefined && config.types.length > 0 && !config.types.includes(event.type)) {
    return false;
  }
  if (config.subjects.length > 0) {
    if (event.subjectId === 'none' || !config.subjects.includes(event.subjectId)) return false;
  }
  return true;
};

const matchesWaitFilter = (event: Event, config: WaitConfig): boolean => {
  if (event.rootId !== config.rootId) return false;
  if (config.interruptTypes.includes(event.type)) return true;
  return matchesFilter(event, config);
};

const barrierSatisfied = (
  selected: readonly Event[],
  subjects: readonly EventSubject[],
  mode: WaitInput['mode'] | undefined,
  interruptTypes: readonly EventType[],
): boolean => {
  if (selected.length === 0) return false;
  if (interruptTypes.length > 0 && selected.some((ev) => interruptTypes.includes(ev.type))) {
    return true;
  }
  if (subjects.length <= 1 || mode === undefined || mode === 'any') return true;
  const needed =
    mode === 'all' ? subjects.length : Math.min(subjects.length, Math.max(1, Math.floor(mode.quorum)));
  const seen = new Set<EventSubject>();
  for (const ev of selected) {
    if (ev.subjectId !== 'none' && subjects.includes(ev.subjectId)) seen.add(ev.subjectId);
  }
  return seen.size >= needed;
};

const replayWait = (
  log: readonly Event[],
  preset: WaitPreset,
  cursor: number,
): { readonly settled: boolean; readonly events: Event[] } => {
  const config = configFor(preset);
  const selected = log
    .filter((ev) => ev.seq > cursor)
    .filter((ev) => matchesWaitFilter(ev, config))
    .sort((a, b) => a.seq - b.seq);
  return {
    settled: barrierSatisfied(selected, config.subjects, config.mode, config.interruptTypes),
    events: selected,
  };
};

const countOf = (value: number): ReturnedCount => (value <= 0 ? 0 : value === 1 ? 1 : 2);

export const appendEvent = (type: EventType, rootId: RootId, subjectId: EventSubject) => {
  if (events.length >= 2) return;
  const event: Event = { seq: events.length + 1, type, rootId, subjectId };
  events = [...events, event];
  if (phase !== 'waiting') return;
  if (event.seq <= afterSeq) return;
  if (!matchesWaitFilter(event, configFor(waitPreset))) return;
  const result = replayWait(events, waitPreset, afterSeq);
  if (!result.settled) return;
  phase = 'resolved';
  returnedCount = countOf(result.events.length);
};

export const startWait = (preset: WaitPreset, cursor: ReturnedCount) => {
  if (phase === 'waiting') return;
  waitPreset = preset;
  afterSeq = cursor;
  const result = replayWait(events, preset, cursor);
  if (result.settled) {
    phase = 'resolved';
    returnedCount = countOf(result.events.length);
  } else {
    phase = 'waiting';
    returnedCount = 0;
  }
};

export const timeoutOrAbort = () => {
  if (phase !== 'waiting') return;
  const snapshot = replayWait(events, waitPreset, afterSeq);
  phase = 'unresolved';
  returnedCount = countOf(snapshot.events.length);
};

export const close = () => {
  if (phase !== 'waiting') return;
  phase = 'closed';
  returnedCount = 0;
};

export const barrierMatchesReplay = () => {
  const presets: readonly WaitPreset[] = [
    'any_s1_r1',
    'all_s1s2_r1',
    'quorum2_s1s2_r1',
    'all_types_work_s1s2_r1',
    'interrupt_s1s2_r1',
    'root2_all_s1s2_r1',
    'all_s2_r1',
  ];
  for (const preset of presets) {
    const config = configFor(preset);
    for (let cursor = 0; cursor <= 2; cursor += 1) {
      const result = replayWait(events, preset, cursor);
      const expected = barrierSatisfied(result.events, config.subjects, config.mode, config.interruptTypes);
      if (result.settled !== expected) return false;
    }
  }
  return true;
};

export const replayedEventsRespectRootAndSeqIsolation = () => {
  const presets: readonly WaitPreset[] = [
    'any_s1_r1',
    'all_s1s2_r1',
    'quorum2_s1s2_r1',
    'all_types_work_s1s2_r1',
    'interrupt_s1s2_r1',
    'root2_all_s1s2_r1',
    'all_s2_r1',
  ];
  for (const preset of presets) {
    const config = configFor(preset);
    for (let cursor = 0; cursor <= 2; cursor += 1) {
      const result = replayWait(events, preset, cursor);
      for (const ev of result.events) {
        if (ev.seq <= cursor) return false;
        if (ev.rootId !== config.rootId) return false;
        if (config.interruptTypes.includes(ev.type)) continue;
        if (config.types !== undefined && config.types.length > 0 && !config.types.includes(ev.type)) {
          return false;
        }
        if (
          config.subjects.length > 0 &&
          (ev.subjectId === 'none' || !config.subjects.includes(ev.subjectId))
        ) {
          return false;
        }
      }
    }
  }
  return true;
};

export const interruptEventsSettleWithinRoot = () => {
  const config = configFor('interrupt_s1s2_r1');
  for (const ev of events) {
    if (ev.seq <= 0) continue;
    if (ev.rootId !== 'r1' || ev.type !== 'question') continue;
    for (let cursor = 0; cursor <= 2; cursor += 1) {
      const result = replayWait(events, 'interrupt_s1s2_r1', cursor);
      if (ev.seq > cursor && !result.events.some((got) => got.seq === ev.seq)) return false;
      if (ev.seq > cursor && !result.settled) return false;
    }
  }
  return config.rootId === 'r1';
};

export const allSubjectsBarrierRequiresEverySubject = () => {
  for (let cursor = 0; cursor <= 2; cursor += 1) {
    const result = replayWait(events, 'all_s1s2_r1', cursor);
    if (result.settled) {
      const seen = new Set<EventSubject>();
      for (const ev of result.events) {
        if (ev.subjectId === 's1' || ev.subjectId === 's2') seen.add(ev.subjectId);
      }
      if (seen.size < 2) return false;
    }
  }
  return true;
};

export const quorum2BarrierRequiresTwoDistinctSubjects = () => {
  for (let cursor = 0; cursor <= 2; cursor += 1) {
    const result = replayWait(events, 'quorum2_s1s2_r1', cursor);
    if (!result.settled) continue;
    const seen = new Set<EventSubject>();
    for (const ev of result.events) {
      if (ev.subjectId === 's1' || ev.subjectId === 's2') seen.add(ev.subjectId);
    }
    if (seen.size < 2) return false;
  }
  return true;
};

export const waitingMeansBarrierNotYetSatisfied = () =>
  phase !== 'waiting' || !replayWait(events, waitPreset, afterSeq).settled;

export const resolvedWaitersAlwaysHaveMatchingEvents = () =>
  phase !== 'resolved' ||
  (returnedCount >= 1 && returnedCount <= replayWait(events, waitPreset, afterSeq).events.length);

export const unresolvedSnapshotIsWithinLog = () =>
  phase !== 'unresolved' || returnedCount <= countOf(replayWait(events, waitPreset, afterSeq).events.length);

export const closedWaitersReturnNoEvents = () => phase !== 'closed' || returnedCount === 0;

export const returnedCountBounded = () => returnedCount >= 0 && returnedCount <= 2;
