/**
 * Generic annotation editor for plugins. It renders a captured screenshot plus
 * marks on a source-pixel canvas, exports a PNG, and hands the snapshot back to
 * the plugin for host attachment + prompt context injection.
 */

import {
  ArrowUpRight,
  Circle,
  Cursor,
  type Icon,
  PencilSimple,
  Rectangle,
  TextT,
} from '@phosphor-icons/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { mapDisplayPointToSource } from './geometry.ts';
import type {
  AnnotationColor,
  AnnotationMark,
  AnnotationPoint,
  AnnotationSize,
  AnnotationSnapshot,
} from './types.ts';

export type ToolId = 'select' | 'arrow' | 'rect' | 'ellipse' | 'freehand' | 'text';

export interface ToolSpec {
  readonly id: ToolId;
  readonly label: string;
  readonly icon: Icon;
  readonly shortcut: string;
}

export const TOOL_SPECS: readonly ToolSpec[] = [
  { id: 'select', label: 'Select / move', icon: Cursor, shortcut: 'V' },
  { id: 'arrow', label: 'Arrow', icon: ArrowUpRight, shortcut: 'A' },
  { id: 'rect', label: 'Rectangle', icon: Rectangle, shortcut: 'R' },
  { id: 'ellipse', label: 'Ellipse', icon: Circle, shortcut: 'O' },
  { id: 'freehand', label: 'Freehand', icon: PencilSimple, shortcut: 'P' },
  { id: 'text', label: 'Text', icon: TextT, shortcut: 'T' },
];

export const TOOL_BY_SHORTCUT = new Map<string, ToolId>(
  TOOL_SPECS.map((spec) => [spec.shortcut.toLowerCase(), spec.id]),
);

export interface ColorSpec {
  readonly id: AnnotationColor;
  readonly label: string;
  readonly cssVar: string;
  readonly className: string;
}

export const COLOR_SPECS: readonly ColorSpec[] = [
  { id: 'red', label: 'Red', cssVar: '--destructive', className: 'bg-destructive' },
  { id: 'amber', label: 'Amber', cssVar: '--warning', className: 'bg-warning' },
  { id: 'green', label: 'Green', cssVar: '--positive', className: 'bg-positive' },
  { id: 'blue', label: 'Blue', cssVar: '--info', className: 'bg-info' },
  { id: 'purple', label: 'Purple', cssVar: '--primary', className: 'bg-primary' },
  { id: 'neutral', label: 'Neutral', cssVar: '--muted-foreground', className: 'bg-muted-foreground' },
];

export const STROKE_WIDTHS = [2, 4, 6] as const;

export function colorClass(color: AnnotationColor): string {
  return COLOR_SPECS.find((spec) => spec.id === color)?.className ?? 'bg-muted-foreground';
}

export function markTypeLabel(type: AnnotationMark['type']): string {
  switch (type) {
    case 'arrow':
      return 'Arrow';
    case 'rect':
      return 'Rectangle';
    case 'ellipse':
      return 'Ellipse';
    case 'freehand':
      return 'Freehand';
    case 'text':
      return 'Text';
  }
}

export type PreviewState = {
  readonly mark: AnnotationMark;
  readonly replaceId?: string | undefined;
};

export type DragState =
  | {
      readonly kind: 'move';
      readonly id: string;
      readonly start: AnnotationPoint;
      readonly original: AnnotationMark;
    }
  | {
      readonly kind: 'draw';
      readonly id: string;
      readonly tool: 'arrow' | 'rect' | 'ellipse' | 'freehand';
      readonly start: AnnotationPoint;
      points: AnnotationPoint[];
    };

export function makeMarkId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function resolveColor(canvas: HTMLCanvasElement, color: AnnotationColor): string {
  const spec = COLOR_SPECS.find((entry) => entry.id === color);
  const style = getComputedStyle(canvas);
  const token = spec === undefined ? '' : style.getPropertyValue(spec.cssVar).trim();
  return token || style.color || 'CanvasText';
}

export function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  to: AnnotationPoint,
  from: AnnotationPoint,
  strokeWidth: number,
): void {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const length = Math.max(10, strokeWidth * 3.5);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - Math.cos(angle - Math.PI / 7) * length, to.y - Math.sin(angle - Math.PI / 7) * length);
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - Math.cos(angle + Math.PI / 7) * length, to.y - Math.sin(angle + Math.PI / 7) * length);
  ctx.stroke();
}

export function drawMark(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  mark: AnnotationMark,
  selected: boolean,
): void {
  const color = resolveColor(canvas, mark.color);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = mark.strokeWidth + (selected ? 2 : 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (mark.type) {
    case 'arrow':
      ctx.beginPath();
      ctx.moveTo(mark.from.x, mark.from.y);
      ctx.lineTo(mark.to.x, mark.to.y);
      ctx.stroke();
      drawArrowHead(ctx, mark.to, mark.from, mark.strokeWidth);
      break;
    case 'rect':
      ctx.strokeRect(mark.x, mark.y, mark.width, mark.height);
      break;
    case 'ellipse':
      ctx.beginPath();
      ctx.ellipse(
        mark.x + mark.width / 2,
        mark.y + mark.height / 2,
        Math.max(0.5, mark.width / 2),
        Math.max(0.5, mark.height / 2),
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      break;
    case 'freehand': {
      const first = mark.points[0];
      if (first === undefined) break;
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      for (let index = 1; index < mark.points.length; index += 1) {
        const point = mark.points[index] as AnnotationPoint;
        ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
      break;
    }
    case 'text': {
      const fontSize = Math.max(14, mark.strokeWidth * 5);
      ctx.font = `${fontSize}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textBaseline = 'bottom';
      ctx.fillText(mark.text, mark.x, mark.y);
      break;
    }
  }
  ctx.restore();
}

export function renderCanvas(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  marks: readonly AnnotationMark[],
  size: AnnotationSize,
  selectedId: string | null,
): void {
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  for (const mark of marks) drawMark(ctx, canvas, mark, mark.id === selectedId);
}

export function markIsMeaningful(mark: AnnotationMark): boolean {
  switch (mark.type) {
    case 'arrow':
      return Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y) > 3;
    case 'rect':
    case 'ellipse':
      return mark.width > 3 && mark.height > 3;
    case 'freehand':
      return mark.points.length > 1;
    case 'text':
      return mark.text.trim() !== '';
  }
}

export function sourcePointFromClient(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
  size: AnnotationSize,
): AnnotationPoint | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return mapDisplayPointToSource({
    x: clientX - rect.left,
    y: clientY - rect.top,
    displayWidth: rect.width,
    displayHeight: rect.height,
    imageWidth: size.width,
    imageHeight: size.height,
  });
}

export function sourcePointFromPointer(
  event: ReactPointerEvent<HTMLCanvasElement>,
  size: AnnotationSize,
): AnnotationPoint | null {
  return sourcePointFromClient(event.currentTarget, event.clientX, event.clientY, size);
}

export interface AnnotationEditorHeader {
  readonly heading: string;
  readonly metaTitle: string;
  readonly metaText: string;
}

export interface AnnotationApplyInput<TTarget, TSurface extends string = string> {
  readonly blob: Blob;
  readonly snapshot: AnnotationSnapshot<TTarget, TSurface>;
}

export interface AnnotationEditorProps<TTarget, TSurface extends string = string> {
  readonly open: boolean;
  readonly imageSrc: string;
  readonly imageSize: AnnotationSize;
  readonly target: TTarget;
  readonly surface: TSurface;
  readonly header: (target: TTarget) => AnnotationEditorHeader;
  readonly canvasDataSlot: string;
  readonly canvasAriaLabel: string;
  readonly canvasClassName: string;
  readonly initialMarks?: readonly AnnotationMark[] | undefined;
  readonly busy?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onCancel: () => void;
  readonly onApply: (input: AnnotationApplyInput<TTarget, TSurface>) => void | Promise<void>;
}
