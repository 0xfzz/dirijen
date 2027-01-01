/**
 * Declarative registry for annotation mark kinds.
 *
 * Every mark-type operation is data in `MARK_KIND_SPECS`; the geometry,
 * serialization, labeling, and drawing helpers dispatch through this registry
 * instead of switching on `mark.type`. New mark kinds register one spec without
 * editing any interpreter. Built-in keys are exhaustively checked at compile
 * time against the `AnnotationMark` union.
 */
import { clamp } from '@dirijen/web-sdk';
import { type AnnotationBounds, clampAnnotationPoint, rectangleFromPoints } from './geometry-primitives.ts';
import type {
  AnnotationArrowMark,
  AnnotationColor,
  AnnotationEllipseMark,
  AnnotationFreehandMark,
  AnnotationMark,
  AnnotationMarkBase,
  AnnotationPinMark,
  AnnotationPoint,
  AnnotationRectMark,
  AnnotationSize,
  AnnotationTextMark,
} from './types.ts';

export const DEFAULT_TEXT_MARK_LABEL = 'Label';

const TEXT_FONT_FAMILY = 'ui-sans-serif, system-ui, sans-serif';

/** Radius in source pixels for a numbered comment pin badge. */
export function pinRadiusForStroke(strokeWidth: number): number {
  return Math.max(12, Math.round(strokeWidth * 3.5));
}

/** Minimal canvas surface consumed by mark draw specs; DOM canvas contexts are assignable. */
export interface AnnotationDrawContext {
  strokeStyle: unknown;
  fillStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textBaseline: string;
  textAlign?: string;
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  fill?(): void;
  strokeRect(x: number, y: number, width: number, height: number): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
  ): void;
  fillText(text: string, x: number, y: number): void;
}

/** Any mark shape that can be described by a registry spec. */
export interface AnnotationMarkShape extends AnnotationMarkBase {
  readonly type: string;
}

export interface AnnotationMarkCreateInput {
  readonly id: string;
  readonly point: AnnotationPoint;
  readonly color: AnnotationColor;
  readonly strokeWidth: number;
  readonly text?: string | undefined;
}

export interface AnnotationMarkResizeInput {
  readonly start: AnnotationPoint;
  readonly point: AnnotationPoint;
  readonly image: AnnotationSize;
  /** Optional accumulated points for path-like marks; defaults to appending `point`. */
  readonly points?: readonly AnnotationPoint[] | undefined;
}

export interface AnnotationMarkTextAccess<M extends AnnotationMarkShape = AnnotationMarkShape> {
  get(mark: M): string;
  set(mark: M, text: string): M;
}

export interface AnnotationMarkKindSpec<M extends AnnotationMarkShape = AnnotationMarkShape> {
  /** Registry key; optional when the spec is registered under an explicit type key. */
  readonly type?: M['type'] | undefined;
  /** Clamp geometry for `image`; the interpreter has already clamped `strokeWidth` to 1..64. */
  normalize(mark: M, image: AnnotationSize): M;
  bounds(mark: M): AnnotationBounds;
  /** `slack` already includes the mark's half stroke width: tolerance + strokeWidth / 2. */
  hitTest(mark: M, point: AnnotationPoint, slack: number): boolean;
  translate(mark: M, dx: number, dy: number): M;
  /** Kind-specific XML attributes; the interpreter adds `type`, `color`, `stroke-width`, `note`. */
  attrs(mark: M): Record<string, string | number>;
  describe(mark: M): string;
  readonly label: string;
  draw(ctx: AnnotationDrawContext, mark: M): void;
  meaningful(mark: M): boolean;
  create(input: AnnotationMarkCreateInput): M;
  resize(mark: M, input: AnnotationMarkResizeInput): M;
  /** Optional inline text editing capability (used by text and text-like kinds). */
  readonly text?: AnnotationMarkTextAccess<M> | undefined;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Math.round(value * 100) / 100);
}

function formatPoint(point: AnnotationPoint): string {
  return `${formatNumber(point.x)},${formatNumber(point.y)}`;
}

function distanceToSegment(point: AnnotationPoint, start: AnnotationPoint, end: AnnotationPoint): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq, 0, 1);
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

export function drawArrowHead(
  ctx: AnnotationDrawContext,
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

type BoxMark = AnnotationRectMark | AnnotationEllipseMark;

function clampBoxBounds(mark: BoxMark, image: AnnotationSize): AnnotationBounds {
  const x1 = clamp(mark.x, 0, image.width);
  const y1 = clamp(mark.y, 0, image.height);
  const x2 = clamp(mark.x + mark.width, 0, image.width);
  const y2 = clamp(mark.y + mark.height, 0, image.height);
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

function boxBounds(mark: BoxMark): AnnotationBounds {
  return { x: mark.x, y: mark.y, width: mark.width, height: mark.height };
}

function boxAttrs(mark: BoxMark): Record<string, string | number> {
  return {
    x: formatNumber(mark.x),
    y: formatNumber(mark.y),
    width: formatNumber(mark.width),
    height: formatNumber(mark.height),
  };
}

function boxDescribe(label: string, mark: BoxMark): string {
  return `${label} at ${formatPoint({ x: mark.x, y: mark.y })}, ${formatNumber(mark.width)}×${formatNumber(mark.height)}`;
}

function boxMeaningful(mark: BoxMark): boolean {
  return mark.width > 3 && mark.height > 3;
}

function boxTranslate<M extends BoxMark>(mark: M, dx: number, dy: number): M {
  return { ...mark, x: mark.x + dx, y: mark.y + dy };
}

function boxResize<M extends BoxMark>(mark: M, input: AnnotationMarkResizeInput): M {
  return { ...mark, ...rectangleFromPoints(input.start, input.point, input.image) };
}

function textMarkBounds(mark: AnnotationTextMark): AnnotationBounds {
  const width = Math.max(40, mark.text.length * mark.strokeWidth * 5);
  const height = Math.max(18, mark.strokeWidth * 5);
  return { x: mark.x, y: mark.y - height, width, height };
}

const arrowMarkKindSpec: AnnotationMarkKindSpec<AnnotationArrowMark> = {
  type: 'arrow',
  label: 'Arrow',
  normalize(mark, image) {
    return {
      ...mark,
      from: clampAnnotationPoint(mark.from, image),
      to: clampAnnotationPoint(mark.to, image),
    };
  },
  bounds(mark) {
    return {
      x: Math.min(mark.from.x, mark.to.x),
      y: Math.min(mark.from.y, mark.to.y),
      width: Math.abs(mark.to.x - mark.from.x),
      height: Math.abs(mark.to.y - mark.from.y),
    };
  },
  hitTest(mark, point, slack) {
    return distanceToSegment(point, mark.from, mark.to) <= slack;
  },
  translate(mark, dx, dy) {
    return {
      ...mark,
      from: { x: mark.from.x + dx, y: mark.from.y + dy },
      to: { x: mark.to.x + dx, y: mark.to.y + dy },
    };
  },
  attrs(mark) {
    return {
      from: formatPoint(mark.from),
      to: formatPoint(mark.to),
    };
  },
  describe(mark) {
    return `Arrow from ${formatPoint(mark.from)} to ${formatPoint(mark.to)}`;
  },
  draw(ctx, mark) {
    ctx.beginPath();
    ctx.moveTo(mark.from.x, mark.from.y);
    ctx.lineTo(mark.to.x, mark.to.y);
    ctx.stroke();
    drawArrowHead(ctx, mark.to, mark.from, mark.strokeWidth);
  },
  meaningful(mark) {
    return Math.hypot(mark.to.x - mark.from.x, mark.to.y - mark.from.y) > 3;
  },
  create(input) {
    return {
      id: input.id,
      type: 'arrow',
      from: input.point,
      to: input.point,
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize(mark, input) {
    return { ...mark, from: input.start, to: input.point };
  },
};

const rectMarkKindSpec: AnnotationMarkKindSpec<AnnotationRectMark> = {
  type: 'rect',
  label: 'Rectangle',
  normalize(mark, image) {
    return { ...mark, ...clampBoxBounds(mark, image) };
  },
  bounds: boxBounds,
  hitTest(mark, point, slack) {
    return (
      point.x >= mark.x - slack &&
      point.x <= mark.x + mark.width + slack &&
      point.y >= mark.y - slack &&
      point.y <= mark.y + mark.height + slack
    );
  },
  translate: boxTranslate,
  attrs: boxAttrs,
  describe(mark) {
    return boxDescribe('Rectangle', mark);
  },
  draw(ctx, mark) {
    ctx.strokeRect(mark.x, mark.y, mark.width, mark.height);
  },
  meaningful: boxMeaningful,
  create(input) {
    return {
      id: input.id,
      type: 'rect',
      x: input.point.x,
      y: input.point.y,
      width: 0,
      height: 0,
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize: boxResize,
};

const ellipseMarkKindSpec: AnnotationMarkKindSpec<AnnotationEllipseMark> = {
  type: 'ellipse',
  label: 'Ellipse',
  normalize(mark, image) {
    return { ...mark, ...clampBoxBounds(mark, image) };
  },
  bounds: boxBounds,
  hitTest(mark, point, slack) {
    const rx = Math.max(1, mark.width / 2);
    const ry = Math.max(1, mark.height / 2);
    const nx = (point.x - (mark.x + rx)) / (rx + slack);
    const ny = (point.y - (mark.y + ry)) / (ry + slack);
    return nx * nx + ny * ny <= 1;
  },
  translate: boxTranslate,
  attrs: boxAttrs,
  describe(mark) {
    return boxDescribe('Ellipse', mark);
  },
  draw(ctx, mark) {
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
  },
  meaningful: boxMeaningful,
  create(input) {
    return {
      id: input.id,
      type: 'ellipse',
      x: input.point.x,
      y: input.point.y,
      width: 0,
      height: 0,
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize: boxResize,
};

const freehandMarkKindSpec: AnnotationMarkKindSpec<AnnotationFreehandMark> = {
  type: 'freehand',
  label: 'Freehand',
  normalize(mark, image) {
    return {
      ...mark,
      points: mark.points.map((point) => clampAnnotationPoint(point, image)),
    };
  },
  bounds(mark) {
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
  },
  hitTest(mark, point, slack) {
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
  },
  translate(mark, dx, dy) {
    return {
      ...mark,
      points: mark.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
    };
  },
  attrs(mark) {
    return { points: mark.points.map(formatPoint).join(' ') };
  },
  describe(mark) {
    return `Freehand stroke with ${mark.points.length} points`;
  },
  draw(ctx, mark) {
    const first = mark.points[0];
    if (first === undefined) return;
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (let index = 1; index < mark.points.length; index += 1) {
      const point = mark.points[index] as AnnotationPoint;
      ctx.lineTo(point.x, point.y);
    }
    ctx.stroke();
  },
  meaningful(mark) {
    return mark.points.length > 1;
  },
  create(input) {
    return {
      id: input.id,
      type: 'freehand',
      points: [input.point],
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize(mark, input) {
    return {
      ...mark,
      points: input.points === undefined ? [...mark.points, input.point] : input.points,
    };
  },
};

const textMarkKindSpec: AnnotationMarkKindSpec<AnnotationTextMark> = {
  type: 'text',
  label: 'Text',
  normalize(mark, image) {
    return {
      ...mark,
      x: clamp(mark.x, 0, image.width),
      y: clamp(mark.y, 0, image.height),
    };
  },
  bounds: textMarkBounds,
  hitTest(mark, point, slack) {
    const bounds = textMarkBounds(mark);
    return (
      point.x >= bounds.x - slack &&
      point.x <= bounds.x + bounds.width + slack &&
      point.y >= bounds.y - slack &&
      point.y <= bounds.y + bounds.height + slack
    );
  },
  translate(mark, dx, dy) {
    return { ...mark, x: mark.x + dx, y: mark.y + dy };
  },
  attrs(mark) {
    return {
      x: formatNumber(mark.x),
      y: formatNumber(mark.y),
      text: mark.text,
    };
  },
  describe(mark) {
    return `Text "${mark.text}" at ${formatPoint({ x: mark.x, y: mark.y })}`;
  },
  draw(ctx, mark) {
    const fontSize = Math.max(14, mark.strokeWidth * 5);
    ctx.font = `${fontSize}px ${TEXT_FONT_FAMILY}`;
    ctx.textBaseline = 'bottom';
    ctx.fillText(mark.text, mark.x, mark.y);
  },
  meaningful(mark) {
    return mark.text.trim() !== '';
  },
  create(input) {
    return {
      id: input.id,
      type: 'text',
      x: input.point.x,
      y: input.point.y,
      text: input.text ?? DEFAULT_TEXT_MARK_LABEL,
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize(mark, input) {
    return { ...mark, x: input.point.x, y: input.point.y };
  },
  text: {
    get: (mark) => mark.text,
    set: (mark, text) => ({ ...mark, text }),
  },
};

const pinMarkKindSpec: AnnotationMarkKindSpec<AnnotationPinMark> = {
  type: 'pin',
  label: 'Pin',
  normalize(mark, image) {
    return {
      ...mark,
      x: clamp(mark.x, 0, image.width),
      y: clamp(mark.y, 0, image.height),
    };
  },
  bounds(mark) {
    const r = pinRadiusForStroke(mark.strokeWidth);
    return { x: mark.x - r, y: mark.y - r, width: r * 2, height: r * 2 };
  },
  hitTest(mark, point, slack) {
    return Math.hypot(point.x - mark.x, point.y - mark.y) <= pinRadiusForStroke(mark.strokeWidth) + slack;
  },
  translate(mark, dx, dy) {
    return { ...mark, x: mark.x + dx, y: mark.y + dy };
  },
  attrs(mark) {
    return {
      x: formatNumber(mark.x),
      y: formatNumber(mark.y),
    };
  },
  describe(mark) {
    return mark.note?.trim() ? mark.note.trim() : `Pin at ${formatPoint({ x: mark.x, y: mark.y })}`;
  },
  draw(ctx, mark) {
    const r = pinRadiusForStroke(mark.strokeWidth);
    ctx.beginPath();
    ctx.ellipse(mark.x, mark.y, r, r, 0, 0, Math.PI * 2);
    ctx.fill?.();
    ctx.strokeStyle = 'white';
    ctx.lineWidth = Math.max(2, Math.round(r * 0.16));
    ctx.stroke();
  },
  meaningful() {
    return true;
  },
  create(input) {
    return {
      id: input.id,
      type: 'pin',
      x: input.point.x,
      y: input.point.y,
      color: input.color,
      strokeWidth: input.strokeWidth,
    };
  },
  resize(mark, input) {
    return { ...mark, x: input.point.x, y: input.point.y };
  },
};

/** Draw a numbered pin badge (white border + filled circle + centered ordinal). */
export function drawPinBadge(
  ctx: AnnotationDrawContext,
  mark: AnnotationPinMark,
  pinNumber: number,
  color: string,
  selected: boolean,
): void {
  const r = pinRadiusForStroke(mark.strokeWidth) + (selected ? 2 : 0);
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(mark.x, mark.y, r, r, 0, 0, Math.PI * 2);
  ctx.fill?.();
  ctx.strokeStyle = 'white';
  ctx.lineWidth = Math.max(2, Math.round(r * 0.16));
  ctx.stroke();
  ctx.fillStyle = 'white';
  ctx.font = `600 ${Math.round(r * 1.1)}px ${TEXT_FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(String(pinNumber), mark.x, mark.y + 1);
  ctx.restore();
}

const BUILTIN_MARK_KIND_SPECS = {
  arrow: arrowMarkKindSpec,
  rect: rectMarkKindSpec,
  ellipse: ellipseMarkKindSpec,
  freehand: freehandMarkKindSpec,
  text: textMarkKindSpec,
  pin: pinMarkKindSpec,
} satisfies Record<AnnotationMark['type'], AnnotationMarkKindSpec>;

/**
 * Single mark-kind registry keyed by `mark.type`. Built-in specs are declared
 * above; plugins/tests can add kinds with `registerAnnotationMarkKind`.
 */
export const MARK_KIND_SPECS: Record<string, AnnotationMarkKindSpec> = {
  ...BUILTIN_MARK_KIND_SPECS,
};

export function markKindSpec(type: string): AnnotationMarkKindSpec {
  if (Object.hasOwn(MARK_KIND_SPECS, type)) {
    const spec = MARK_KIND_SPECS[type];
    if (spec !== undefined) return spec;
  }
  throw new Error(`Unknown annotation mark kind: ${type}`);
}

/** Register one mark-kind spec and return a disposer that removes it. */
export function registerAnnotationMarkKind<M extends AnnotationMarkShape>(
  spec: AnnotationMarkKindSpec<M>,
): () => void;
export function registerAnnotationMarkKind<M extends AnnotationMarkShape>(
  type: string,
  spec: AnnotationMarkKindSpec<M>,
): () => void;
export function registerAnnotationMarkKind<M extends AnnotationMarkShape>(
  typeOrSpec: string | AnnotationMarkKindSpec<M>,
  maybeSpec?: AnnotationMarkKindSpec<M>,
): () => void {
  let type: string;
  let spec: AnnotationMarkKindSpec<M>;
  if (typeof typeOrSpec === 'string') {
    if (maybeSpec === undefined) throw new Error('registerAnnotationMarkKind requires a mark kind spec.');
    type = typeOrSpec;
    spec = maybeSpec;
  } else {
    if (typeOrSpec.type === undefined) {
      throw new Error('MARK_KIND_SPECS specs need a type unless registered with an explicit key.');
    }
    type = typeOrSpec.type;
    spec = typeOrSpec;
  }
  if (Object.hasOwn(MARK_KIND_SPECS, type)) {
    throw new Error(`Annotation mark kind "${type}" is already registered.`);
  }
  const registered: AnnotationMarkKindSpec = spec;
  MARK_KIND_SPECS[type] = registered;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (MARK_KIND_SPECS[type] === registered) delete MARK_KIND_SPECS[type];
  };
}

function clampAnnotationStrokeWidth(strokeWidth: number): number {
  return clamp(strokeWidth, 1, 64);
}

export function normalizeMark(mark: AnnotationMark, image: AnnotationSize): AnnotationMark {
  const clamped = { ...mark, strokeWidth: clampAnnotationStrokeWidth(mark.strokeWidth) } as AnnotationMark;
  return markKindSpec(mark.type).normalize(clamped, image) as AnnotationMark;
}

export function markBounds(mark: AnnotationMark): AnnotationBounds {
  return markKindSpec(mark.type).bounds(mark);
}

export function hitTestMark(mark: AnnotationMark, point: AnnotationPoint, tolerance: number): boolean {
  const slack = tolerance + mark.strokeWidth / 2;
  return markKindSpec(mark.type).hitTest(mark, point, slack);
}

export function translateMark(mark: AnnotationMark, dx: number, dy: number): AnnotationMark {
  return markKindSpec(mark.type).translate(mark, dx, dy) as AnnotationMark;
}

export function markAttrs(mark: AnnotationMark): Record<string, string | number> {
  const attrs: Record<string, string | number> = {
    type: mark.type,
    color: mark.color,
    'stroke-width': formatNumber(mark.strokeWidth),
  };
  if (mark.note !== undefined && mark.note.trim() !== '') attrs['note'] = mark.note.trim();
  return { ...attrs, ...markKindSpec(mark.type).attrs(mark) };
}

export function describeMark(mark: AnnotationMark): string {
  return markKindSpec(mark.type).describe(mark);
}

export function markLabel(type: string): string {
  return markKindSpec(type).label;
}

export function markMeaningful(mark: AnnotationMark): boolean {
  return markKindSpec(mark.type).meaningful(mark);
}

export function drawMarkKind(ctx: AnnotationDrawContext, mark: AnnotationMark): void {
  markKindSpec(mark.type).draw(ctx, mark);
}

export function createAnnotationMark(type: string, input: AnnotationMarkCreateInput): AnnotationMark {
  return markKindSpec(type).create(input) as AnnotationMark;
}

export function resizeAnnotationMark(mark: AnnotationMark, input: AnnotationMarkResizeInput): AnnotationMark {
  return markKindSpec(mark.type).resize(mark, input) as AnnotationMark;
}

export function markText(mark: AnnotationMark): string | undefined {
  return markKindSpec(mark.type).text?.get(mark);
}

export function setMarkText(mark: AnnotationMark, text: string): AnnotationMark | undefined {
  const access = markKindSpec(mark.type).text;
  return access === undefined ? undefined : (access.set(mark, text) as AnnotationMark);
}
