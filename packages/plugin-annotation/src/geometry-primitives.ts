/** Pure annotation geometry primitives shared by the mark registry and helpers. */
import { clamp } from '@dirijen/web-sdk';
import type { AnnotationPoint, AnnotationSize } from './types.ts';

export interface AnnotationDisplayMappingInput {
  readonly x: number;
  readonly y: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
}

export interface AnnotationBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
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
