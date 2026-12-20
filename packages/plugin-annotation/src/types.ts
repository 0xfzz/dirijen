/**
 * Generic annotation contracts shared by annotation-enabled plugins.
 *
 * Surface-specific target metadata, serializers, and filenames stay in each
 * plugin; only the common mark model, snapshot envelope, and prompt block
 * rendering live here. This package is optional plugin infrastructure and is
 * never imported by `@dirijen/web` or `@dirijen/web-sdk`.
 */
import {
  createDirijenBlockPrompt,
  createDirijenCustomBlock,
  normalizeWorkspaceAttachmentPath,
  type PromptReference,
} from '@dirijen/web-sdk';
import { type AnnotationReferenceInfo, buildAnnotationReference } from './reference.ts';

export interface AnnotationSize {
  readonly width: number;
  readonly height: number;
}

export interface AnnotationPoint {
  readonly x: number;
  readonly y: number;
}

export type AnnotationColor = 'red' | 'amber' | 'green' | 'blue' | 'purple' | 'neutral';

export interface AnnotationMarkBase {
  readonly id: string;
  readonly color: AnnotationColor;
  readonly strokeWidth: number;
  readonly note?: string | undefined;
}

export interface AnnotationArrowMark extends AnnotationMarkBase {
  readonly type: 'arrow';
  readonly from: AnnotationPoint;
  readonly to: AnnotationPoint;
}

export interface AnnotationRectMark extends AnnotationMarkBase {
  readonly type: 'rect';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AnnotationEllipseMark extends AnnotationMarkBase {
  readonly type: 'ellipse';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AnnotationFreehandMark extends AnnotationMarkBase {
  readonly type: 'freehand';
  readonly points: readonly AnnotationPoint[];
}

export interface AnnotationTextMark extends AnnotationMarkBase {
  readonly type: 'text';
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

export type AnnotationMark =
  | AnnotationArrowMark
  | AnnotationRectMark
  | AnnotationEllipseMark
  | AnnotationFreehandMark
  | AnnotationTextMark;

export interface AnnotationSnapshot<TTarget, TSurface extends string = string> {
  readonly surface: TSurface;
  readonly target: TTarget;
  readonly image: AnnotationSize;
  readonly marks: readonly AnnotationMark[];
  readonly generalNote?: string | undefined;
}

export interface AnnotationAttachment {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly path: string;
  readonly uri: string;
  readonly previewUrl?: string | undefined;
}

export interface AnnotationSurfaceAdapter<TTarget> {
  /** Human-readable surface name used in validation errors. */
  readonly label: string;
  readonly capturedAt: (target: TTarget) => number;
  readonly promptAttributes: (target: TTarget) => Record<string, string | undefined>;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return String(Math.round(value * 100) / 100);
}

function formatPoint(point: AnnotationPoint): string {
  return `${formatNumber(point.x)},${formatNumber(point.y)}`;
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function markAttributes(mark: AnnotationMark): Record<string, string | number> {
  const attrs: Record<string, string | number> = {
    type: mark.type,
    color: mark.color,
    'stroke-width': formatNumber(mark.strokeWidth),
  };
  if (mark.note !== undefined && mark.note.trim() !== '') attrs['note'] = mark.note.trim();
  switch (mark.type) {
    case 'arrow':
      attrs['from'] = formatPoint(mark.from);
      attrs['to'] = formatPoint(mark.to);
      break;
    case 'rect':
    case 'ellipse':
      attrs['x'] = formatNumber(mark.x);
      attrs['y'] = formatNumber(mark.y);
      attrs['width'] = formatNumber(mark.width);
      attrs['height'] = formatNumber(mark.height);
      break;
    case 'freehand':
      attrs['points'] = mark.points.map(formatPoint).join(' ');
      break;
    case 'text':
      attrs['x'] = formatNumber(mark.x);
      attrs['y'] = formatNumber(mark.y);
      attrs['text'] = mark.text;
      break;
  }
  return attrs;
}

export function assertAnnotationAttachmentPath(path: string, label = 'Annotation'): string {
  const normalized = normalizeWorkspaceAttachmentPath(path);
  if (normalized !== null) return normalized;
  const candidate = path.trim().replace(/\\/g, '/');
  if (candidate.includes('/../') || candidate.endsWith('/..')) {
    throw new Error(`${label} attachment path cannot escape .ansambel/attachments/.`);
  }
  throw new Error(
    `${label} context requires an attachment stored under .ansambel/attachments/. Upload it through the host first.`,
  );
}

export function describeAnnotationMark(mark: AnnotationMark): string {
  switch (mark.type) {
    case 'arrow':
      return `Arrow from ${formatPoint(mark.from)} to ${formatPoint(mark.to)}`;
    case 'rect':
      return `Rectangle at ${formatPoint({ x: mark.x, y: mark.y })}, ${formatNumber(mark.width)}×${formatNumber(mark.height)}`;
    case 'ellipse':
      return `Ellipse at ${formatPoint({ x: mark.x, y: mark.y })}, ${formatNumber(mark.width)}×${formatNumber(mark.height)}`;
    case 'freehand':
      return `Freehand stroke with ${mark.points.length} points`;
    case 'text':
      return `Text "${mark.text}" at ${formatPoint({ x: mark.x, y: mark.y })}`;
  }
}

/** Render the shared `<dirijen_annotation>` block from a host-uploaded attachment. */
export function renderAnnotationContext<TTarget, TSurface extends string>(
  snapshot: AnnotationSnapshot<TTarget, TSurface>,
  attachment: AnnotationAttachment,
  adapter: AnnotationSurfaceAdapter<TTarget>,
): string {
  const path = assertAnnotationAttachmentPath(attachment.path, adapter.label);
  const name = attachment.name.trim();
  const attachmentId = attachment.id.trim();
  if (name === '' || attachmentId === '') {
    throw new Error(`${adapter.label} annotation context requires an uploaded attachment id and name.`);
  }
  const attributes: Record<string, string> = {
    surface: snapshot.surface,
    image: name,
  };
  for (const [key, value] of Object.entries(adapter.promptAttributes(snapshot.target))) {
    if (value !== undefined && value !== '') attributes[key] = value;
  }
  attributes['captured-at'] = new Date(adapter.capturedAt(snapshot.target)).toISOString();
  const block = createDirijenBlockPrompt('annotation', {
    attributes,
    indent: '  ',
  });
  createDirijenCustomBlock(block, 'annotated-image', {
    attributes: {
      name,
      path,
      'attachment-id': attachmentId,
      'media-type': attachment.mediaType.trim() || 'image/png',
    },
  });
  for (const mark of snapshot.marks) {
    createDirijenCustomBlock(block, 'mark', { attributes: markAttributes(mark) });
  }
  if (snapshot.generalNote !== undefined && snapshot.generalNote.trim() !== '') {
    createDirijenCustomBlock(block, 'note', { body: escapeText(snapshot.generalNote.trim()) });
  }
  return block.render();
}

/** Timestamp fragment used by surface-specific annotation filenames. */
export function annotationFileStamp(capturedAt: number): string {
  return new Date(capturedAt).toISOString().replace(/[:.]/g, '-');
}

export interface AnnotationMentionOptions {
  readonly label: string;
  readonly name?: string | undefined;
  readonly detail?: string | undefined;
  readonly target?: string | undefined;
  readonly url?: string | undefined;
  /** Rendered `<dirijen_annotation>` block sent with the prompt. */
  readonly serialized: string;
}

/**
 * Build a structured annotation mention for the composer/transcript instead of
 * appending raw XML context text to the prompt. The serialized block still
 * rides along and is emitted by the server as referenced context on send.
 */
export function buildAnnotationMention<TTarget, TSurface extends string>(
  snapshot: AnnotationSnapshot<TTarget, TSurface>,
  attachment: AnnotationAttachment,
  options: AnnotationMentionOptions,
): PromptReference | null {
  const path = assertAnnotationAttachmentPath(attachment.path, options.label);
  const notes: string[] = [];
  for (const mark of snapshot.marks) {
    const note = mark.note?.trim();
    if (note !== undefined && note !== '') notes.push(note);
  }
  const generalNote = snapshot.generalNote?.trim();
  if (generalNote !== undefined && generalNote !== '') notes.push(generalNote);
  const previewUrl = attachment.previewUrl?.trim();
  const annotation: AnnotationReferenceInfo = {
    surface: snapshot.surface,
    ...(options.target !== undefined && options.target.trim() !== ''
      ? { target: options.target.trim() }
      : {}),
    ...(options.url !== undefined && options.url.trim() !== '' ? { url: options.url.trim() } : {}),
    image: { width: snapshot.image.width, height: snapshot.image.height },
    markCount: snapshot.marks.length,
    ...(notes.length > 0 ? { notes } : {}),
    ...(previewUrl !== undefined && previewUrl !== '' ? { previewUrl } : {}),
    attachmentId: attachment.id,
  };
  return buildAnnotationReference({
    label: options.label,
    ...(options.name !== undefined ? { name: options.name } : {}),
    ...(options.detail !== undefined ? { detail: options.detail } : {}),
    path,
    serialized: options.serialized,
    annotation,
  });
}

/** Sanitize one filename segment, preserving an optional fallback. */
export function safeAnnotationFilePart(value: string, fallback: string, maxLength = 48): string {
  return (
    value
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, maxLength) || fallback
  );
}
