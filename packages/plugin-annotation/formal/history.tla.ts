/**
 * DIRECT — exercises `packages/plugin-annotation/src/geometry.ts`
 * (`createAnnotationHistory`, `commitAnnotationHistory`,
 * `undoAnnotationHistory`, `redoAnnotationHistory`).
 *
 * State: `history` over three mark values.
 * Bounds: max history entries 2; marks `a|b|c`.
 * No constraints or symmetry reductions.
 * Exclusions: React editor state, geometry clamping/hit testing.
 */
import {
  type AnnotationHistory,
  commitAnnotationHistory,
  createAnnotationHistory,
  redoAnnotationHistory,
  undoAnnotationHistory,
} from '../src/geometry.ts';

type Mark = 'a' | 'b' | 'c';

let history: AnnotationHistory<Mark> = createAnnotationHistory<Mark>('a');

export const commit = (next: Mark) => {
  history = commitAnnotationHistory(history, next, 2);
};

export const undo = () => {
  history = undoAnnotationHistory(history);
};

export const redo = () => {
  history = redoAnnotationHistory(history);
};

const sequence = (value: AnnotationHistory<Mark>): Mark[] => [...value.past, value.present, ...value.future];
const sameSequence = (left: readonly Mark[], right: readonly Mark[]): boolean => {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
};

export const noAdjacentDuplicates = () => {
  const items = sequence(history);
  for (let i = 1; i < items.length; i += 1) {
    if (items[i - 1] === items[i]) return false;
  }
  return true;
};

export const historyStaysBounded = () =>
  history.past.length <= 2 && history.future.length <= 2 && sequence(history).length <= 5;

export const undoThenRedoRestores = () => {
  const undone = undoAnnotationHistory(history);
  const redone = redoAnnotationHistory(undone);
  return sameSequence(sequence(history), sequence(redone));
};

export const redoThenUndoRestores = () => {
  if (history.future.length === 0) return true;
  const redone = redoAnnotationHistory(history);
  const undone = undoAnnotationHistory(redone);
  return sameSequence(sequence(history), sequence(undone));
};
