/** Pure annotation geometry and history helpers. */
import { clamp } from '@dirijen/web-sdk';
import type { AnnotationMark, AnnotationPoint, AnnotationSize } from './types.ts';

export interface AnnotationDisplayMappingInput {
  readonly x: number;
  readonly y: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
}

export function clampAnnotationPoint(point: AnnotationPoint, image: AnnotationSize): AnnotationPoint {
  return {
    x: clamp(point.x, 0, Math.max(0, image.width)),
    y: clamp(point.y, 0, Math.max(0, image.height)),
  };
}

export function mapDisplayPointToSource(input: AnnotationDisplayMappingInput): AnnotationPoint {
  const imageWidth = Math.max(1, input.imageWidth);
  const imageHeight = Math.max(1, input.imageHeight);
  const displayWidth = Math.max(1, input.displayWidth);
  const displayHeight = Math.max(1, input.displayHeight);
  const scale = Math.min(displayWidth / imageWidth, displayHeight / imageHeight);
  const offsetX = (displayWidth - imageWidth * scale) / 2;
  const offsetY = (displayHeight - imageHeight * scale) / 2;
  return clampAnnotationPoint(
    { x: (input.x - offsetX) / scale, y: (input.y - offsetY) / scale },
    { width: imageWidth, height: imageHeight },
  );
}

export function rectangleFromPoints(
  from: AnnotationPoint,
  to: AnnotationPoint,
  image?: AnnotationSize,
): { x: number; y: number; width: number; height: number } {
  const start = image === undefined ? from : clampAnnotationPoint(from, image);
  const end = image === undefined ? to : clampAnnotationPoint(to, image);
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

export function normalizeAnnotationMark(mark: AnnotationMark, image: AnnotationSize): AnnotationMark {
  const strokeWidth = clamp(mark.strokeWidth, 1, 64);
  switch (mark.type) {
    case 'arrow':
      return {
        ...mark,
        strokeWidth,
        from: clampAnnotationPoint(mark.from, image),
        to: clampAnnotationPoint(mark.to, image),
      };
    case 'rect':
    case 'ellipse': {
      const x1 = clamp(mark.x, 0, image.width);
      const y1 = clamp(mark.y, 0, image.height);
      const x2 = clamp(mark.x + mark.width, 0, image.width);
      const y2 = clamp(mark.y + mark.height, 0, image.height);
      return {
        ...mark,
        strokeWidth,
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
      };
    }
    case 'freehand':
      return {
        ...mark,
        strokeWidth,
        points: mark.points.map((point) => clampAnnotationPoint(point, image)),
      };
    case 'text':
      return {
        ...mark,
        strokeWidth,
        x: clamp(mark.x, 0, image.width),
        y: clamp(mark.y, 0, image.height),
      };
  }
}

export interface AnnotationBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function textMarkBounds(mark: Extract<AnnotationMark, { type: 'text' }>): AnnotationBounds {
  const width = Math.max(40, mark.text.length * mark.strokeWidth * 5);
  const height = Math.max(18, mark.strokeWidth * 5);
  return { x: mark.x, y: mark.y - height, width, height };
}

/** Source-pixel bounds for selection chrome, comment pins, and note bubbles. */
export function annotationMarkBounds(mark: AnnotationMark): AnnotationBounds {
  switch (mark.type) {
    case 'arrow':
      return {
        x: Math.min(mark.from.x, mark.to.x),
        y: Math.min(mark.from.y, mark.to.y),
        width: Math.abs(mark.to.x - mark.from.x),
        height: Math.abs(mark.to.y - mark.from.y),
      };
    case 'rect':
    case 'ellipse':
      return { x: mark.x, y: mark.y, width: mark.width, height: mark.height };
    case 'freehand': {
      const first = mark.points[0];
      if (first === undefined) return { x: 0, y: 0, width: 0, height: 0 };
      let minX = first.x;
      let minY = first.y;
      let maxX = first.x;
      let maxY = first.y;
      for (const point of mark.points) {
        if (point.x < minX) minX = point.x;
        if (point.x > maxX) maxX = point.x;
        if (point.y < minY) minY = point.y;
        if (point.y > maxY) maxY = point.y;
      }
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }
    case 'text':
      return textMarkBounds(mark);
  }
}

function distanceToSegment(point: AnnotationPoint, start: AnnotationPoint, end: AnnotationPoint): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq, 0, 1);
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

function hitTestMark(mark: AnnotationMark, point: AnnotationPoint, tolerance: number): boolean {
  const slack = tolerance + mark.strokeWidth / 2;
  switch (mark.type) {
    case 'arrow':
      return distanceToSegment(point, mark.from, mark.to) <= slack;
    case 'rect':
      return (
        point.x >= mark.x - slack &&
        point.x <= mark.x + mark.width + slack &&
        point.y >= mark.y - slack &&
        point.y <= mark.y + mark.height + slack
      );
    case 'ellipse': {
      const rx = Math.max(1, mark.width / 2);
      const ry = Math.max(1, mark.height / 2);
      const nx = (point.x - (mark.x + rx)) / (rx + slack);
      const ny = (point.y - (mark.y + ry)) / (ry + slack);
      return nx * nx + ny * ny <= 1;
    }
    case 'freehand': {
      if (mark.points.length === 1) {
        const first = mark.points[0] as AnnotationPoint;
        return Math.hypot(point.x - first.x, point.y - first.y) <= slack;
      }
      for (let index = 1; index < mark.points.length; index += 1) {
        const start = mark.points[index - 1] as AnnotationPoint;
        const end = mark.points[index] as AnnotationPoint;
        if (distanceToSegment(point, start, end) <= slack) return true;
      }
      return false;
    }
    case 'text': {
      const bounds = textMarkBounds(mark);
      return (
        point.x >= bounds.x - slack &&
        point.x <= bounds.x + bounds.width + slack &&
        point.y >= bounds.y - slack &&
        point.y <= bounds.y + bounds.height + slack
      );
    }
  }
}

export function hitTestAnnotationMarks(
  marks: readonly AnnotationMark[],
  point: AnnotationPoint,
  tolerance = 8,
): AnnotationMark | null {
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const mark = marks[index];
    if (mark !== undefined && hitTestMark(mark, point, tolerance)) return mark;
  }
  return null;
}

export function translateAnnotationMark(mark: AnnotationMark, dx: number, dy: number): AnnotationMark {
  switch (mark.type) {
    case 'arrow':
      return {
        ...mark,
        from: { x: mark.from.x + dx, y: mark.from.y + dy },
        to: { x: mark.to.x + dx, y: mark.to.y + dy },
      };
    case 'rect':
    case 'ellipse':
      return { ...mark, x: mark.x + dx, y: mark.y + dy };
    case 'freehand':
      return {
        ...mark,
        points: mark.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      };
    case 'text':
      return { ...mark, x: mark.x + dx, y: mark.y + dy };
  }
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
