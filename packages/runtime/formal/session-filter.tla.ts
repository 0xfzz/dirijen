/**
 * DIRECT — exercises session filter matching in
 * `packages/runtime/src/sessions/session/config.ts` (`matches`).
 *
 * State: one session projection (adapter, state, pending attention, parent)
 * and the selected filter preset.
 * Bounds: 2 adapters × 3 states × pending 0|1 × parent none|s1 × 8 filters =
 * 192 cases.
 * Properties: `matches` agrees with the independent predicate for every
 * filter dimension; multi-state filters are a union of single-state matches.
 * Exclusions: normalisation and config-value validation (`session-config.tla.ts`).
 * @covers packages/runtime/src/sessions/session/config.ts
 */
import type { Session, SessionFilter } from '@dirijen/protocol';
import { matches } from '../src/sessions/session/config.ts';

type AdapterId = 'a1' | 'a2';
type SState = 'idle' | 'working' | 'blocked';
type Parent = 'none' | 's1';
type FilterKind =
  | 'empty'
  | 'adapter_a1'
  | 'adapter_a2'
  | 'parent_null'
  | 'parent_s1'
  | 'state_idle'
  | 'state_multi'
  | 'needing';

let adapterId: AdapterId = 'a1';
let sessionState: SState = 'idle';
let pending: 0 | 1 = 0;
let parent: Parent = 'none';
let filterKind: FilterKind = 'empty';

export const chooseSession = (adapter: AdapterId, state: SState, pendingCount: 0 | 1, parentId: Parent) => {
  adapterId = adapter;
  sessionState = state;
  pending = pendingCount;
  parent = parentId;
};

export const chooseFilter = (next: FilterKind) => {
  filterKind = next;
};

const sessionOf = (): Session =>
  ({
    id: 's1',
    adapterId,
    state: sessionState,
    pendingAttention: pending === 1 ? ['q1'] : [],
    parentSessionId: parent === 'none' ? null : 's1',
    updatedAt: 0,
    cwd: '/work',
  }) as unknown as Session;

const filterOf = (): SessionFilter => {
  if (filterKind === 'adapter_a1') return { adapterId: 'a1' };
  if (filterKind === 'adapter_a2') return { adapterId: 'a2' };
  if (filterKind === 'parent_null') return { parentSessionId: null };
  if (filterKind === 'parent_s1') return { parentSessionId: 's1' };
  if (filterKind === 'state_idle') return { state: 'idle' };
  if (filterKind === 'state_multi') return { state: ['idle', 'blocked'] };
  if (filterKind === 'needing') return { needingAttention: true };
  return {};
};

const expectedMatches = (): boolean => {
  const current = sessionOf();
  if (filterKind === 'adapter_a1') return current.adapterId === 'a1';
  if (filterKind === 'adapter_a2') return current.adapterId === 'a2';
  if (filterKind === 'parent_null') return current.parentSessionId === null;
  if (filterKind === 'parent_s1') return current.parentSessionId === 's1';
  if (filterKind === 'state_idle') return current.state === 'idle';
  if (filterKind === 'state_multi') return current.state === 'idle' || current.state === 'blocked';
  if (filterKind === 'needing') {
    return current.state === 'blocked' || current.pendingAttention.length > 0;
  }
  return true;
};

export const matchesFollowsFilterPredicate = () => matches(sessionOf(), filterOf()) === expectedMatches();

export const multiStateFilterIsUnion = () => {
  if (filterKind !== 'state_multi') return true;
  const current = sessionOf();
  return (
    matches(current, { state: ['idle', 'blocked'] }) ===
    (matches(current, { state: 'idle' }) || matches(current, { state: 'blocked' }))
  );
};
