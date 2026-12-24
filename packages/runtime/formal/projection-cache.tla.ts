/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/projection-cache.ts`
 * (`createProjectionCache`: cold build, incremental advance, retained-window
 * rebuild on head eviction/rewind/empty, `afterSeq`/`beforeSeq` cold bypass,
 * `roles`/`limit` post-projection selection, delete/clear, per-session
 * isolation) against `src/transcript.ts` `project`.
 *
 * State: `lastCase` selects one of 14 cache scenarios; `caseHolds` records the
 * evaluated result in the action.
 * Bounds: fixed event streams of at most 3 items over sessions `s1|s2`, turns
 * `turn_1|turn_2`, seq 1..3.
 * Properties: cached projections equal cold `project` for unfiltered reads,
 * after each incremental append, after head eviction/rewind/empty-window
 * rebuilds, and for `roles`/`limit` selections; `afterSeq`/`beforeSeq` reads
 * equal cold filtered projections and do not corrupt later cached reads;
 * delete/clear force a rebuild that still matches cold projection; sessions do
 * not leak projections into each other; empty windows project empty.
 * Exclusions: `MAX_CACHED_PROJECTORS` LRU eviction (64 sessions exceed the
 * bounded model), real bus retention/Effect queues, persistence replay.
 */
import type { StreamItem } from '@dirijen/protocol';
import type { Bus } from '../src/bus.ts';
import { createProjectionCache } from '../src/sessions/session/projection-cache.ts';
import { project } from '../src/transcript.ts';

type RuntimeItem = Extract<StreamItem, { stream: 'runtime' }>;
type AgentItem = Extract<StreamItem, { stream: 'agent' }>;
type CaseId =
  | 'cold_matches_project'
  | 'incremental_matches_project'
  | 'after_seq_bypass'
  | 'before_seq_bypass'
  | 'roles_selection'
  | 'limit_selection'
  | 'head_eviction_rebuild'
  | 'rewind_rebuild'
  | 'emptied_rebuild'
  | 'delete_rebuilds'
  | 'clear_rebuilds'
  | 'session_isolation'
  | 'empty_cold'
  | 'filtered_does_not_corrupt_cache';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const runtime = (seq: number, event: RuntimeItem['event'], sessionId = 's1'): StreamItem => ({
  stream: 'runtime',
  seq,
  at: seq,
  sessionId,
  event,
});

const agent = (
  seq: number,
  event: AgentItem['event'],
  sessionId = 's1',
  turnId: AgentItem['turnId'] = 'turn_1',
): StreamItem => ({
  stream: 'agent',
  seq,
  at: seq,
  sessionId,
  adapterId: 'a1',
  parentSessionId: null,
  turnId,
  event,
});

const prompt = (seq: number, sessionId = 's1'): StreamItem =>
  runtime(seq, { type: 'prompt.submitted', sessionId, turnId: 'turn_1', text: 'a' }, sessionId);
const delta = (seq: number, text: string, sessionId = 's1'): StreamItem =>
  agent(seq, { type: 'text.delta', text }, sessionId);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const fakeBus = (items: () => StreamItem[], other?: () => StreamItem[]): Bus =>
  ({
    itemsFor: (id: string) => (id === 's2' && other !== undefined ? other() : id === 's1' ? items() : []),
  }) as unknown as Bus;

const evaluate = (id: CaseId): boolean => {
  if (id === 'cold_matches_project') {
    const items = [prompt(1), delta(2, 'a')];
    const cache = createProjectionCache(fakeBus(() => items));
    return sameJson(cache.projectedMessages('s1', {}), project(items, {}));
  }
  if (id === 'incremental_matches_project') {
    let items = [prompt(1), delta(2, 'a')];
    const cache = createProjectionCache(fakeBus(() => items));
    const first = cache.projectedMessages('s1', {});
    items = [...items, delta(3, 'b')];
    const second = cache.projectedMessages('s1', {});
    return sameJson(first, project(items.slice(0, 2), {})) && sameJson(second, project(items, {}));
  }
  if (id === 'after_seq_bypass') {
    const items = [prompt(1), delta(2, 'a'), delta(3, 'b')];
    const cache = createProjectionCache(fakeBus(() => items));
    return (
      sameJson(cache.projectedMessages('s1', { afterSeq: 1 }), project(items, { afterSeq: 1 })) &&
      sameJson(cache.projectedMessages('s1', {}), project(items, {}))
    );
  }
  if (id === 'before_seq_bypass') {
    const items = [prompt(1), delta(2, 'a'), delta(3, 'b')];
    const cache = createProjectionCache(fakeBus(() => items));
    return (
      sameJson(cache.projectedMessages('s1', { beforeSeq: 3 }), project(items, { beforeSeq: 3 })) &&
      sameJson(cache.projectedMessages('s1', {}), project(items, {}))
    );
  }
  if (id === 'roles_selection') {
    const items = [prompt(1), delta(2, 'a')];
    const cache = createProjectionCache(fakeBus(() => items));
    return sameJson(
      cache.projectedMessages('s1', { roles: ['assistant'] }),
      project(items, { roles: ['assistant'] }),
    );
  }
  if (id === 'limit_selection') {
    const items = [prompt(1), delta(2, 'a'), delta(3, 'b')];
    const cache = createProjectionCache(fakeBus(() => items));
    return (
      sameJson(cache.projectedMessages('s1', { limit: 1 }), project(items, { limit: 1 })) &&
      sameJson(cache.projectedMessages('s1', {}), project(items, {}))
    );
  }
  if (id === 'head_eviction_rebuild') {
    let items = [prompt(1), delta(2, 'a')];
    const cache = createProjectionCache(fakeBus(() => items));
    const before = cache.projectedMessages('s1', {});
    items = [items[1] as StreamItem, delta(3, 'b')];
    const after = cache.projectedMessages('s1', {});
    return sameJson(before, project([prompt(1), delta(2, 'a')], {})) && sameJson(after, project(items, {}));
  }
  if (id === 'rewind_rebuild') {
    let items = [prompt(1), delta(2, 'a')];
    const cache = createProjectionCache(fakeBus(() => items));
    const before = cache.projectedMessages('s1', {});
    items = [prompt(1)];
    const after = cache.projectedMessages('s1', {});
    return sameJson(before, project([prompt(1), delta(2, 'a')], {})) && sameJson(after, project(items, {}));
  }
  if (id === 'emptied_rebuild') {
    let items = [prompt(1)];
    const cache = createProjectionCache(fakeBus(() => items));
    const before = cache.projectedMessages('s1', {});
    items = [];
    const after = cache.projectedMessages('s1', {});
    return sameJson(before, project([prompt(1)], {})) && sameJson(after, project([], {}));
  }
  if (id === 'delete_rebuilds') {
    const items = [prompt(1), delta(2, 'a')];
    const cache = createProjectionCache(fakeBus(() => items));
    const before = cache.projectedMessages('s1', {});
    cache.delete('s1');
    const after = cache.projectedMessages('s1', {});
    return sameJson(before, project(items, {})) && sameJson(after, project(items, {}));
  }
  if (id === 'clear_rebuilds') {
    const items = [prompt(1), delta(2, 'a')];
    const other = [prompt(1, 's2'), delta(2, 'x', 's2')];
    const cache = createProjectionCache(
      fakeBus(
        () => items,
        () => other,
      ),
    );
    const before = cache.projectedMessages('s1', {});
    const beforeOther = cache.projectedMessages('s2', {});
    cache.clear();
    const after = cache.projectedMessages('s1', {});
    const afterOther = cache.projectedMessages('s2', {});
    return (
      sameJson(before, project(items, {})) &&
      sameJson(beforeOther, project(other, {})) &&
      sameJson(after, project(items, {})) &&
      sameJson(afterOther, project(other, {}))
    );
  }
  if (id === 'session_isolation') {
    const items = [prompt(1), delta(2, 'a')];
    const other = [prompt(1, 's2'), delta(2, 'x', 's2'), delta(3, 'y', 's2')];
    const cache = createProjectionCache(
      fakeBus(
        () => items,
        () => other,
      ),
    );
    return (
      sameJson(cache.projectedMessages('s1', {}), project(items, {})) &&
      sameJson(cache.projectedMessages('s2', {}), project(other, {})) &&
      sameJson(cache.projectedMessages('s1', {}), project(items, {}))
    );
  }
  if (id === 'empty_cold') {
    const cache = createProjectionCache(fakeBus(() => []));
    return sameJson(cache.projectedMessages('s1', {}), project([], {}));
  }
  const items = [prompt(1), delta(2, 'a'), delta(3, 'b')];
  const cache = createProjectionCache(fakeBus(() => items));
  const filtered = cache.projectedMessages('s1', { afterSeq: 0 });
  const full = cache.projectedMessages('s1', {});
  return sameJson(filtered, project(items, { afterSeq: 0 })) && sameJson(full, project(items, {}));
};

export const checkProjectionCacheCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const projectionCacheCasesHold = () => lastCase === 'none' || caseHolds;
