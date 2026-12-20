/**
 * Browser-specific annotation target metadata and prompt serialization.
 * Generic geometry, editor, and serializer behavior live in the optional
 * `@dirijen/plugin-annotation` toolkit; the web SDK stays annotation-agnostic.
 */
import {
  type AnnotationAttachment,
  type AnnotationColor,
  type AnnotationMark,
  type AnnotationPoint,
  type AnnotationSize,
  type AnnotationSnapshot,
  type AnnotationSurfaceAdapter,
  annotationFileStamp,
  buildAnnotationMention,
  describeAnnotationMark,
  renderAnnotationContext,
} from '@dirijen/plugin-annotation';

export type BrowserAnnotationSize = AnnotationSize;
export type BrowserAnnotationPoint = AnnotationPoint;

export interface BrowserAnnotationTarget {
  readonly surface: 'virtual-browser';
  readonly url: string;
  readonly title: string;
  readonly viewport: BrowserAnnotationSize;
  readonly capturedAt: number;
}

export type BrowserAnnotationColor = AnnotationColor;
export type BrowserAnnotationMark = AnnotationMark;
export type BrowserArrowMark = Extract<AnnotationMark, { type: 'arrow' }>;
export type BrowserRectMark = Extract<AnnotationMark, { type: 'rect' }>;
export type BrowserEllipseMark = Extract<AnnotationMark, { type: 'ellipse' }>;
export type BrowserFreehandMark = Extract<AnnotationMark, { type: 'freehand' }>;
export type BrowserTextMark = Extract<AnnotationMark, { type: 'text' }>;

export type BrowserAnnotationSnapshot = AnnotationSnapshot<BrowserAnnotationTarget, 'virtual-browser'>;
export type BrowserAnnotationAttachment = AnnotationAttachment;

export function describeBrowserAnnotationMark(mark: BrowserAnnotationMark): string {
  return describeAnnotationMark(mark);
}

/** Safe, descriptive file name for an annotated browser screenshot. */
export function browserAnnotationFileName(target: BrowserAnnotationTarget): string {
  let host = 'page';
  try {
    host = new URL(target.url).hostname.replace(/[^a-zA-Z0-9.-]+/g, '-') || 'page';
  } catch {
    // Keep fallback for non-URL pages such as about:blank.
  }
  return `browser-annotation-${host}-${annotationFileStamp(target.capturedAt)}.png`;
}

const BROWSER_ANNOTATION_SURFACE: AnnotationSurfaceAdapter<BrowserAnnotationTarget> = {
  label: 'Browser',
  capturedAt: (target) => target.capturedAt,
  promptAttributes: (target) => ({
    url: target.url,
    title: target.title,
    viewport: `${Math.round(target.viewport.width)}x${Math.round(target.viewport.height)}`,
  }),
};

/** Render the `<dirijen_annotation>` block from a host-uploaded attachment. */
export function renderBrowserAnnotationContext(
  snapshot: BrowserAnnotationSnapshot,
  attachment: BrowserAnnotationAttachment,
): string {
  return renderAnnotationContext(snapshot, attachment, BROWSER_ANNOTATION_SURFACE);
}

/** Display-first annotation mention used by the composer reference tray and transcript. */
export function buildBrowserAnnotationReference(
  snapshot: BrowserAnnotationSnapshot,
  attachment: BrowserAnnotationAttachment,
): ReturnType<typeof buildAnnotationMention> {
  const title = snapshot.target.title.trim();
  let host = 'Browser screenshot';
  try {
    host = new URL(snapshot.target.url).hostname || host;
  } catch {
    // Keep fallback for non-URL pages such as about:blank.
  }
  const label = title !== '' ? title : host;
  const detail = title !== '' ? `${title} · ${snapshot.target.url}` : snapshot.target.url;
  return buildAnnotationMention(snapshot, attachment, {
    label,
    name: label,
    detail,
    target: label,
    url: snapshot.target.url,
    serialized: renderBrowserAnnotationContext(snapshot, attachment),
  });
}
