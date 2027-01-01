/**
 * Generic annotation contracts shared by annotation-enabled plugins.
 *
 * Surface-specific target metadata, serializers, and filenames stay in each
 * plugin; only the common mark model, snapshot envelope, and prompt block
 * rendering live here. This package is optional plugin infrastructure and is
 * never imported by `@dirijen/web` or `@dirijen/web-sdk`.
 */
import {
  ATTACHMENT_WORKSPACE_DIR,
  normalizeWorkspaceAttachmentPath,
  type PromptReference,
} from '@dirijen/web-sdk';
import { buildAnnotationBlock } from './annotation-block.ts';
import { describeMark, markAttrs } from './mark-kinds.ts';
import type { TimestampFormatterPort } from './ports.ts';
import { type AnnotationReferenceInfo, buildAnnotationReference } from './reference.ts';
import { defaultTimestampFormatter } from './timestamp.ts';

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

export interface AnnotationPinMark extends AnnotationMarkBase {
  readonly type: 'pin';
  readonly x: number;
  readonly y: number;
}

export type AnnotationMark =
  | AnnotationArrowMark
  | AnnotationRectMark
  | AnnotationEllipseMark
  | AnnotationFreehandMark
  | AnnotationTextMark
  | AnnotationPinMark;

/** Map each pin mark id to its 1-based display ordinal (`1, 2, 3…`). */
export function pinNumberMap(marks: readonly AnnotationMark[]): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  let next = 1;
  for (const mark of marks) {
    if (mark.type === 'pin') {
      map.set(mark.id, next);
      next += 1;
    }
  }
  return map;
}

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

export function assertAnnotationAttachmentPath(path: string, label = 'Annotation'): string {
  const normalized = normalizeWorkspaceAttachmentPath(path);
  if (normalized !== null) return normalized;
  const candidate = path.trim().replace(/\\/g, '/');
  if (candidate.includes('/../') || candidate.endsWith('/..')) {
    throw new Error(`${label} attachment path cannot escape ${ATTACHMENT_WORKSPACE_DIR}/.`);
  }
  throw new Error(
    `${label} context requires an attachment stored under ${ATTACHMENT_WORKSPACE_DIR}/. Upload it through the host first.`,
  );
}

export function describeAnnotationMark(mark: AnnotationMark): string {
  return describeMark(mark);
}

/** Render the shared `<dirijen_annotation>` block from a host-uploaded attachment. */
export function renderAnnotationContext<TTarget, TSurface extends string>(
  snapshot: AnnotationSnapshot<TTarget, TSurface>,
  attachment: AnnotationAttachment,
  adapter: AnnotationSurfaceAdapter<TTarget>,
  timestamps: TimestampFormatterPort = defaultTimestampFormatter,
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
  const pinNumbers = pinNumberMap(snapshot.marks);
  const block = buildAnnotationBlock({
    surface: snapshot.surface,
    imageName: name,
    capturedAt: timestamps.toIsoString(adapter.capturedAt(snapshot.target)),
    attributes,
    attachment: {
      name,
      path,
      attachmentId,
      mediaType: attachment.mediaType.trim() || 'image/png',
    },
    marks: snapshot.marks.map((mark) => {
      const attrs = markAttrs(mark);
      const pinIndex = pinNumbers.get(mark.id);
      return pinIndex === undefined ? attrs : { ...attrs, index: pinIndex };
    }),
    note: snapshot.generalNote?.trim(),
  });
  return block.render();
}

/** Timestamp fragment used by surface-specific annotation filenames. */
export function annotationFileStamp(
  capturedAt: number,
  timestamps: TimestampFormatterPort = defaultTimestampFormatter,
): string {
  return timestamps.toFileStamp(capturedAt);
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
  const pinNumbers = pinNumberMap(snapshot.marks);
  for (const mark of snapshot.marks) {
    const note = mark.note?.trim();
    if (note === undefined || note === '') continue;
    const pinIndex = pinNumbers.get(mark.id);
    notes.push(pinIndex === undefined ? note : `${pinIndex}. ${note}`);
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
