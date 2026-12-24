/**
 * DIRECT — exercises `packages/coordination/src/authority-descendant.ts`
 * (`isDescendant`) extracted from `authority.ts` so broker policy modules can
 * be model-checked without `node:crypto`.
 *
 * State: `caseProbe` selects one ancestor/target/hop-bound scenario over a
 * fixed participant tree (`r -> a -> b -> d`, `r -> c`, cycle `p <-> q`) plus
 * missing ids.
 * Actions: `chooseDescendantCase`.
 * Bounds: 7 participants, maxHops 1..6 (default ceiling + 2); fixed cycle.
 * Properties: self is always a descendant; each edge and transitive ancestor
 * is found with enough hops; children never match their parent as ancestor;
 * unrelated branches/missing participants are false; the hop bound is exact
 * (distance d requires maxHops >= d); a cycle not containing the ancestor is
 * rejected within the bound.
 * Exclusions: real CoordStore/SQL participant lookup, concurrent tree mutation,
 * participant rootId validation (callers pair with getParticipant), depth cap
 * enforcement itself (`authority.tla.ts`).
 * @covers packages/coordination/src/authority-descendant.ts
 */
import { isDescendant } from '../src/authority-descendant.ts';
import type { CoordStore } from '../src/store.ts';
import type { ParticipantId } from '../src/types.ts';

type CaseProbe =
  | 'self_root'
  | 'self_missing'
  | 'direct_child'
  | 'grandchild'
  | 'great_grandchild_default'
  | 'great_grandchild_boundary_false'
  | 'great_grandchild_boundary_true'
  | 'child_not_ancestor_of_parent'
  | 'sibling_not_descendant'
  | 'unrelated_branch'
  | 'missing_target'
  | 'cycle_without_ancestor'
  | 'reverse_cycle_direction';

let caseProbe: CaseProbe = 'self_root';

export const chooseDescendantCase = (next: CaseProbe) => {
  caseProbe = next;
};

const tree: Readonly<Record<string, string | null>> = {
  r: null,
  a: 'r',
  b: 'a',
  c: 'r',
  d: 'b',
  p: 'q',
  q: 'p',
};

const makeStore = (): Pick<CoordStore, 'getParticipant'> =>
  ({
    getParticipant(id: string) {
      if (!(id in tree)) return null;
      return {
        id: id as ParticipantId,
        parentId: tree[id] as ParticipantId | null,
      };
    },
  }) as unknown as Pick<CoordStore, 'getParticipant'>;

const id = (value: string): ParticipantId => value as ParticipantId;

const evaluate = (probe: CaseProbe): boolean => {
  const store = makeStore();
  if (probe === 'self_root') return isDescendant(store, id('r'), id('r')) === true;
  if (probe === 'self_missing') return isDescendant(store, id('ghost'), id('ghost')) === true;
  if (probe === 'direct_child') return isDescendant(store, id('r'), id('a')) === true;
  if (probe === 'grandchild') return isDescendant(store, id('r'), id('b')) === true;
  if (probe === 'great_grandchild_default') return isDescendant(store, id('r'), id('d')) === true;
  if (probe === 'great_grandchild_boundary_false') {
    return isDescendant(store, id('r'), id('d'), 2) === false;
  }
  if (probe === 'great_grandchild_boundary_true') {
    return isDescendant(store, id('r'), id('d'), 3) === true;
  }
  if (probe === 'child_not_ancestor_of_parent') return isDescendant(store, id('a'), id('r')) === false;
  if (probe === 'sibling_not_descendant') return isDescendant(store, id('b'), id('c')) === false;
  if (probe === 'unrelated_branch') return isDescendant(store, id('a'), id('c')) === false;
  if (probe === 'missing_target') return isDescendant(store, id('r'), id('ghost')) === false;
  if (probe === 'cycle_without_ancestor') return isDescendant(store, id('r'), id('q')) === false;
  return isDescendant(store, id('p'), id('q')) === true;
};

export const descendantCasesHold = () => evaluate(caseProbe);

export const ancestorRelationIsAsymmetricOnTree = () =>
  isDescendant(makeStore(), id('r'), id('a')) &&
  !isDescendant(makeStore(), id('a'), id('r')) &&
  isDescendant(makeStore(), id('a'), id('d')) &&
  !isDescendant(makeStore(), id('d'), id('a'));
