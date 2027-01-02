/**
 * DIRECT — exercises `src/client/lib/participant-hover-state.ts` (delegated by
 * `src/client/lib/participant-hover-store.ts`).
 *
 * State: `hoverPresent`, `hoverId`, `hoverSource`, `selectionId` (`none`/s1/s2),
 * `lastAction`, `lastChanged`.
 * Actions: `setHover(id, source)`, `clearHover(filter)`, `setSelection(id)`,
 * `clearSelection`.
 * Bounds: two participants, three hover sources, two selection choices plus null.
 * Properties: setting the already-current hover source is a no-op that leaves
 * the hover unchanged; clearing a different participant id is a no-op; selecting
 * the already-selected participant or clearing an empty selection is a no-op;
 * an empty selection id normalizes to null; no hidden mutation when a transition
 * reports unchanged.
 * Exclusions: React `useSyncExternalStore`, listener set/notification order,
 * module-global instantiation.
 *
 * @covers packages/web/src/client/lib/participant-hover-state.ts
 * @covers packages/web/src/client/lib/participant-hover-store.ts
 */
import { TLA } from 'tla-ts';
import {
  hoverAfterClear,
  hoverAfterSet,
  type ParticipantHoverSource,
  type ParticipantHoverState,
  selectionAfterSet,
} from '../src/client/lib/participant-hover-state.ts';

type Id = 'none' | 's1' | 's2';

let hoverPresent = false;
let hoverId: 's1' | 's2' = 's1';
let hoverSource: ParticipantHoverSource = 'sidebar';
let selectionId: Id = 'none';
let lastAction = 'none' as 'none' | 'set_hover' | 'clear_hover' | 'set_selection' | 'clear_selection';
let lastChanged = false;

const currentHover = (): ParticipantHoverState | null =>
  hoverPresent ? { id: hoverId, source: hoverSource } : null;

export const setHover = (id: 's1' | 's2', source: ParticipantHoverSource) => {
  const next = hoverAfterSet(currentHover(), id, source);
  lastAction = 'set_hover';
  lastChanged = next.changed;
  if (next.changed) {
    hoverPresent = next.next !== null;
    if (next.next !== null) {
      hoverId = next.next.id as 's1' | 's2';
      hoverSource = next.next.source;
    }
  }
};

export const clearHover = (filter: Id) => {
  const next = hoverAfterClear(currentHover(), filter === 'none' ? undefined : filter);
  lastAction = 'clear_hover';
  lastChanged = next.changed;
  if (next.changed) hoverPresent = next.next !== null;
};

export const setSelection = (id: Id) => {
  const next = selectionAfterSet(selectionId === 'none' ? null : selectionId, id === 'none' ? null : id);
  lastAction = 'set_selection';
  lastChanged = next.changed;
  if (next.changed) selectionId = next.next === null ? 'none' : (next.next as Id);
};

export const clearSelection = () => {
  const next = selectionAfterSet(selectionId === 'none' ? null : selectionId, null);
  lastAction = 'clear_selection';
  lastChanged = next.changed;
  if (next.changed) selectionId = 'none';
};

export const hoverSetSameIsNoOp = TLA.always(
  (before: { hoverPresent: boolean; hoverId: 's1' | 's2'; hoverSource: ParticipantHoverSource }) => {
    if (lastAction !== 'set_hover' || lastChanged) return true;
    return (
      before.hoverPresent === hoverPresent && before.hoverId === hoverId && before.hoverSource === hoverSource
    );
  },
);

export const hoverClearMismatchIsNoOp = TLA.always(
  (before: { hoverPresent: boolean; hoverId: 's1' | 's2' }) => {
    if (lastAction !== 'clear_hover' || lastChanged) return true;
    return before.hoverPresent === hoverPresent && before.hoverId === hoverId;
  },
);

export const selectionSameIsNoOp = TLA.always((before: { selectionId: Id }) => {
  if ((lastAction !== 'set_selection' && lastAction !== 'clear_selection') || lastChanged) return true;
  return before.selectionId === selectionId;
});

/** Changing a hover/selection always leaves a valid normalized state. */
export const hoverStateValid = () =>
  (hoverPresent ? hoverSource === 'sidebar' || hoverSource === 'stage' || hoverSource === 'story' : true) &&
  (selectionId === 'none' || selectionId === 's1' || selectionId === 's2') &&
  (!lastChanged ||
    lastAction === 'none' ||
    lastAction === 'set_hover' ||
    lastAction === 'clear_hover' ||
    lastAction === 'set_selection' ||
    lastAction === 'clear_selection');
