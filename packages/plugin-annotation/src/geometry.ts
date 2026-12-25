/** Pure annotation geometry and history helpers. */
import type { AnnotationBounds } from './geometry-primitives.ts';
import { hitTestMark, markBounds, normalizeMark, translateMark } from './mark-kinds.ts';
import type { AnnotationMark, AnnotationPoint, AnnotationSize } from './types.ts';

export type { AnnotationBounds, AnnotationDisplayMappingInput } from './geometry-primitives.ts';
export { clampAnnotationPoint, mapDisplayPointToSource, rectangleFromPoints } from './geometry-primitives.ts';

export function normalizeAnnotationMark(mark: AnnotationMark, image: AnnotationSize): AnnotationMark {
  return normalizeMark(mark, image);
}

/** Source-pixel bounds for selection chrome, comment pins, and note bubbles. */
export function annotationMarkBounds(mark: AnnotationMark): AnnotationBounds {
  return markBounds(mark);
}

/** Shared default hit-test slop (in source pixels) for pointer selection. */
export const DEFAULT_HIT_TOLERANCE = 8;
/** Backwards-compatible alias for {@link DEFAULT_HIT_TOLERANCE}. */
export const ANNOTATION_HIT_TOLERANCE = DEFAULT_HIT_TOLERANCE;

export function hitTestAnnotationMarks(
  marks: readonly AnnotationMark[],
  point: AnnotationPoint,
  tolerance = DEFAULT_HIT_TOLERANCE,
): AnnotationMark | null {
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const mark = marks[index];
    if (mark !== undefined && hitTestMark(mark, point, tolerance)) return mark;
  }
  return null;
}

export function translateAnnotationMark(mark: AnnotationMark, dx: number, dy: number): AnnotationMark {
  return translateMark(mark, dx, dy);
}

export interface AnnotationHistory<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
}

export function createAnnotationHistory<T>(initial: T): AnnotationHistory<T> {
  return { past: [], present: initial, future: [] };
}

export function commitAnnotationHistory<T>(
  history: AnnotationHistory<T>,
  next: T,
  maxEntries = 100,
): AnnotationHistory<T> {
  if (Object.is(history.present, next)) return history;
  const past = [...history.past, history.present];
  return {
    past: past.slice(Math.max(0, past.length - maxEntries)),
    present: next,
    future: [],
  };
}

export function undoAnnotationHistory<T>(history: AnnotationHistory<T>): AnnotationHistory<T> {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1] as T;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] };
}

export function redoAnnotationHistory<T>(history: AnnotationHistory<T>): AnnotationHistory<T> {
  if (history.future.length === 0) return history;
  const next = history.future[0] as T;
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) };
}
