/** Tool/color/stroke specs and shared editor helpers for the annotation canvas. */
import { ArrowUpRight, Cursor, type Icon, MapPin, PencilSimple, Rectangle } from '@phosphor-icons/react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { mapDisplayPointToSource } from './geometry.ts';
import {
  drawArrowHead as drawArrowHeadShape,
  drawMarkKind,
  drawPinBadge,
  markLabel,
  markMeaningful,
} from './mark-kinds.ts';
import type {
  AnnotationEditorPorts,
  CanvasLike,
  ColorResolverPort,
  IdGeneratorPort,
  LoadedAnnotationImage,
  MeasurableCanvas,
} from './ports.ts';
import {
  type AnnotationColor,
  type AnnotationMark,
  type AnnotationPoint,
  type AnnotationSize,
  type AnnotationSnapshot,
  pinNumberMap,
} from './types.ts';

export type MarkToolId = AnnotationMark['type'];
export type ToolId = 'select' | MarkToolId;

export const DEFAULT_ANNOTATION_TOOL: ToolId = 'pin';
export const DEFAULT_ANNOTATION_COLOR: AnnotationColor = 'red';
export const DEFAULT_ANNOTATION_STROKE_WIDTH = 4;
/** Shared class applied to every annotation editor canvas. */
export const ANNOTATION_CANVAS_CLASS = 'dirijen-annotation-canvas';
export { DEFAULT_TEXT_MARK_LABEL } from './mark-kinds.ts';
export { pinNumberMap };

export interface ToolSpec {
  readonly id: ToolId;
  readonly label: string;
  readonly icon: Icon;
  readonly shortcut: string;
}

/**
 * Primary 5-tool floating pill (`DEC-02: A`). Legacy `ellipse` and `text` marks
 * stay supported in `MARK_KIND_SPECS` for rendering, moving, and exporting.
 */
export const TOOL_SPECS: readonly ToolSpec[] = [
  { id: 'pin', label: 'Pin note', icon: MapPin, shortcut: 'C' },
  { id: 'arrow', label: 'Arrow', icon: ArrowUpRight, shortcut: 'A' },
  { id: 'rect', label: 'Box', icon: Rectangle, shortcut: 'R' },
  { id: 'freehand', label: 'Draw', icon: PencilSimple, shortcut: 'P' },
  { id: 'select', label: 'Select', icon: Cursor, shortcut: 'V' },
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

export function markTypeLabel(type: string): string {
  return markLabel(type);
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
      readonly tool: MarkToolId;
      readonly start: AnnotationPoint;
      points: AnnotationPoint[];
      readonly mark: AnnotationMark;
    };

export function makeMarkId(prefix: string, ids: IdGeneratorPort): string {
  return ids.nextId(prefix);
}

export function resolveAnnotationColor(
  colors: ColorResolverPort,
  color: AnnotationColor,
  canvas?: CanvasLike,
): string {
  return colors.resolve(color, canvas);
}

export function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  to: AnnotationPoint,
  from: AnnotationPoint,
  strokeWidth: number,
): void {
  drawArrowHeadShape(ctx, to, from, strokeWidth);
}

export function drawMark(
  ctx: CanvasRenderingContext2D,
  canvas: CanvasLike | undefined,
  mark: AnnotationMark,
  selected: boolean,
  colors: ColorResolverPort,
): void {
  const color = resolveAnnotationColor(colors, mark.color, canvas);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = mark.strokeWidth + (selected ? 2 : 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawMarkKind(ctx, mark);
  ctx.restore();
}

export function renderCanvas(
  canvas: HTMLCanvasElement,
  image: LoadedAnnotationImage,
  marks: readonly AnnotationMark[],
  size: AnnotationSize,
  selectedId: string | null,
  colors: ColorResolverPort,
): void {
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image as CanvasImageSource, 0, 0, width, height);
  const pinNumbers = pinNumberMap(marks);
  for (const mark of marks) {
    if (mark.type === 'pin') {
      const color = resolveAnnotationColor(colors, mark.color, canvas);
      drawPinBadge(ctx, mark, pinNumbers.get(mark.id) ?? 1, color, mark.id === selectedId);
    } else {
      drawMark(ctx, canvas, mark, mark.id === selectedId, colors);
    }
  }
}

export function markIsMeaningful(mark: AnnotationMark): boolean {
  return markMeaningful(mark);
}

export function sourcePointFromClient(
  canvas: MeasurableCanvas,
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

export type AnnotationAttachDestination =
  | { readonly kind: 'session'; readonly sessionId: string; readonly label: string }
  | { readonly kind: 'new-chat' }
  | { readonly kind: 'later' };

export interface AnnotationAttachTargetsConfig {
  readonly sessions: readonly Extract<AnnotationAttachDestination, { kind: 'session' }>[];
  readonly selected: AnnotationAttachDestination;
  readonly onSelect: (destination: AnnotationAttachDestination) => void;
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
  /** Optional destination picker for full-page surfaces (omitted in docked panels). */
  readonly attachTargets?: AnnotationAttachTargetsConfig | undefined;
  /** Inject browser/ID/canvas ports; defaults to the DOM adapter. */
  readonly ports?: Partial<AnnotationEditorPorts> | undefined;
  readonly onCancel: () => void;
  readonly onApply: (input: AnnotationApplyInput<TTarget, TSurface>) => void | Promise<void>;
}
