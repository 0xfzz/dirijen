/**
 * Annotation-specific prompt-reference contract, builder, wire sanitizer, and
 * kind registration spec. This lives in the optional annotation toolkit so the
 * host SDK/core stays completely annotation-agnostic: the plugin server module
 * registers this spec through `ctx.promptReferences.register(...)`.
 */
import {
  buildPromptReference,
  type DirijenPromptBlockData,
  isRecord,
  normalizeWorkspaceAttachmentPath,
  type PromptReference,
  type PromptReferenceBlockRecovery,
  type PromptReferenceData,
  type PromptReferenceKindSpec,
} from '@dirijen/web-sdk';

export interface AnnotationReferenceImage {
  readonly width: number;
  readonly height: number;
}

export interface AnnotationReferenceInfo {
  /** Surface id, e.g. `virtual-browser` or `virtual-android`. */
  readonly surface: string;
  /** Human-friendly target, e.g. the page title or device model. */
  readonly target?: string | undefined;
  /** Target URL (browser annotations only). */
  readonly url?: string | undefined;
  readonly image?: AnnotationReferenceImage | undefined;
  readonly markCount: number;
  /** Mark notes and the overall canvas note, in reading order. */
  readonly notes?: readonly string[] | undefined;
  /** Server attachment preview URL (`/api/attachments/<id>`), when available. */
  readonly previewUrl?: string | undefined;
  readonly attachmentId?: string | undefined;
}

export interface AnnotationReferenceInput {
  readonly label: string;
  readonly name?: string | undefined;
  readonly detail?: string | undefined;
  readonly path: string;
  /** Full `<dirijen_annotation>` context block sent to the harness. */
  readonly serialized: string;
  readonly token?: string | undefined;
  readonly annotation: AnnotationReferenceInfo;
  readonly id?: string | undefined;
}

const ANNOTATION_ATTACHMENT_ID_RE = /^att_[a-f0-9-]+$/i;

function sanitizeAnnotationReferenceInfo(
  raw: unknown,
  options: { readonly trustPreviewUrl: boolean },
): AnnotationReferenceInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const surface = typeof raw['surface'] === 'string' ? raw['surface'].trim().slice(0, 64) : '';
  if (surface === '') return undefined;
  const rawMarkCount = raw['markCount'];
  const markCount =
    typeof rawMarkCount === 'number' && Number.isFinite(rawMarkCount)
      ? Math.max(0, Math.min(9999, Math.trunc(rawMarkCount)))
      : 0;
  const target =
    typeof raw['target'] === 'string' && raw['target'].trim() !== ''
      ? raw['target'].trim().slice(0, 240)
      : undefined;
  const url =
    typeof raw['url'] === 'string' && raw['url'].trim() !== '' ? raw['url'].trim().slice(0, 2048) : undefined;
  let image: AnnotationReferenceInfo['image'];
  if (isRecord(raw['image'])) {
    const width = raw['image']['width'];
    const height = raw['image']['height'];
    if (
      typeof width === 'number' &&
      Number.isFinite(width) &&
      width > 0 &&
      typeof height === 'number' &&
      Number.isFinite(height) &&
      height > 0
    ) {
      image = { width: Math.round(width), height: Math.round(height) };
    }
  }
  const notes = Array.isArray(raw['notes'])
    ? raw['notes']
        .filter((note): note is string => typeof note === 'string')
        .map((note) => note.trim().slice(0, 1000))
        .filter((note) => note !== '')
        .slice(0, 12)
    : [];
  const rawAttachmentId = typeof raw['attachmentId'] === 'string' ? raw['attachmentId'].trim() : '';
  const attachmentId = ANNOTATION_ATTACHMENT_ID_RE.test(rawAttachmentId) ? rawAttachmentId : undefined;
  const rawPreviewUrl =
    options.trustPreviewUrl && typeof raw['previewUrl'] === 'string' && raw['previewUrl'].trim() !== ''
      ? raw['previewUrl'].trim().slice(0, 2048)
      : undefined;
  const previewUrl =
    options.trustPreviewUrl && rawPreviewUrl !== undefined
      ? rawPreviewUrl
      : attachmentId !== undefined
        ? `/api/attachments/${attachmentId}`
        : undefined;
  return {
    surface,
    markCount,
    ...(target !== undefined ? { target } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(image !== undefined ? { image } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    ...(attachmentId !== undefined ? { attachmentId } : {}),
    ...(previewUrl !== undefined ? { previewUrl } : {}),
  };
}

/** Serialize annotation display metadata into the generic prompt-reference payload map. */
export function annotationReferenceData(info: AnnotationReferenceInfo): PromptReferenceData {
  return {
    surface: info.surface,
    markCount: info.markCount,
    ...(info.target !== undefined ? { target: info.target } : {}),
    ...(info.url !== undefined ? { url: info.url } : {}),
    ...(info.image !== undefined ? { image: { width: info.image.width, height: info.image.height } } : {}),
    ...(info.notes !== undefined && info.notes.length > 0 ? { notes: [...info.notes] } : {}),
    ...(info.previewUrl !== undefined ? { previewUrl: info.previewUrl } : {}),
    ...(info.attachmentId !== undefined ? { attachmentId: info.attachmentId } : {}),
  };
}

/** Read typed annotation display metadata from a generic prompt reference. */
export function annotationReferenceInfoOf(reference: {
  readonly data?: PromptReferenceData | undefined;
  /** Legacy/client field retained for tolerant rendering of historical payloads. */
  readonly annotation?: unknown;
}): AnnotationReferenceInfo | undefined {
  const rawData = reference.data !== undefined ? reference.data : reference.annotation;
  return sanitizeAnnotationReferenceInfo(rawData, { trustPreviewUrl: true });
}

/** Validate + sanitize untrusted annotation reference payloads from the wire. */
export function parseAnnotationReferenceData(
  rawData: unknown,
  rawReference?: Readonly<Record<string, unknown>>,
): AnnotationReferenceInfo | undefined {
  const legacy = rawReference?.['annotation'];
  const source = rawData !== undefined ? rawData : legacy;
  return sanitizeAnnotationReferenceInfo(source, { trustPreviewUrl: false });
}

/**
 * Build a display-first annotation mention while retaining its serialized
 * `<dirijen_annotation>` context block and generic structured `data`.
 */
export function buildAnnotationReference(input: AnnotationReferenceInput): PromptReference | null {
  const label = input.label.trim();
  const path = input.path.trim();
  const serialized = input.serialized.trim();
  const annotation = sanitizeAnnotationReferenceInfo(input.annotation, { trustPreviewUrl: true });
  if (label === '' || path === '' || serialized === '' || annotation === undefined) return null;
  return buildPromptReference({
    kind: 'annotation',
    label,
    ...(input.id !== undefined ? { id: input.id } : {}),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
    ...(input.token !== undefined ? { token: input.token } : {}),
    path,
    serialized,
    data: annotationReferenceData(annotation),
  });
}

function parseDimensionPair(value: string | undefined): AnnotationReferenceImage | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(value.trim());
  if (match === null) return undefined;
  const width = Number.parseInt(match[1] ?? '', 10);
  const height = Number.parseInt(match[2] ?? '', 10);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  return { width, height };
}

function hostnameOf(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return '';
  }
}

/**
 * Recover a legacy inline `<dirijen_annotation>` block into the same structured
 * reference payload that current annotation editors attach through the composer.
 */
export function recoverAnnotationReferenceFromBlock(
  block: DirijenPromptBlockData,
): PromptReferenceBlockRecovery | null {
  if (block.slug !== 'annotation') return null;
  const surface = block.attributes['surface']?.trim() ?? '';
  if (surface === '') return null;
  const imageChild = block.children.find((child) => child.tag === 'annotated-image');
  const path = normalizeWorkspaceAttachmentPath(imageChild?.attributes['path'] ?? '');
  if (path === null) return null;
  const imageName =
    imageChild?.attributes['name']?.trim() ||
    block.attributes['image']?.trim() ||
    path.slice(path.lastIndexOf('/') + 1);
  const attachmentId = imageChild?.attributes['attachment-id']?.trim() || undefined;
  const title = block.attributes['title']?.trim() || block.attributes['target']?.trim() || '';
  const url = block.attributes['url']?.trim() || '';
  const model = block.attributes['model']?.trim() || '';
  const serial = block.attributes['serial']?.trim() || '';
  const androidVersion =
    block.attributes['android']?.trim() || block.attributes['android-version']?.trim() || '';
  const surfaceLabel = surface
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  const label = title || model || serial || hostnameOf(url) || imageName || surfaceLabel || 'Annotation';
  const detail =
    title !== '' && url !== ''
      ? `${title} · ${url}`
      : url !== '' || title !== ''
        ? url || title
        : [serial, androidVersion !== '' ? `Android ${androidVersion}` : ''].filter(Boolean).join(' · ') ||
          label;
  const image =
    parseDimensionPair(block.attributes['viewport']) ?? parseDimensionPair(block.attributes['resolution']);
  const marks = block.children.filter((child) => child.tag === 'mark');
  const notes: string[] = [];
  for (const mark of marks) {
    const note = mark.attributes['note']?.trim();
    if (note !== undefined && note !== '') notes.push(note);
  }
  for (const child of block.children) {
    if (child.tag !== 'note') continue;
    const note = child.body?.trim();
    if (note !== undefined && note !== '') notes.push(note);
  }
  const info: AnnotationReferenceInfo = {
    surface,
    target: label,
    ...(url !== '' ? { url } : {}),
    ...(image !== undefined ? { image } : {}),
    markCount: marks.length,
    ...(notes.length > 0 ? { notes } : {}),
    ...(attachmentId !== undefined && attachmentId !== '' ? { attachmentId } : {}),
  };
  return {
    name: label,
    path,
    detail,
    data: annotationReferenceData(info),
  };
}

/**
 * Server-side kind spec registered by annotation-enabled plugins. It validates
 * the `<dirijen_annotation>` block through the shared runtime prompt-block parser, requires
 * attachment paths under `.ansambel/attachments/`, derives preview URLs from
 * trusted attachment ids, and emits each annotation block as outbound context.
 */
export const annotationPromptReferenceKind: PromptReferenceKindSpec = {
  kind: 'annotation',
  label: 'Annotation',
  blockSlug: 'annotation',
  normalizePath: normalizeWorkspaceAttachmentPath,
  parseData: (rawData, rawReference) => {
    const info = parseAnnotationReferenceData(rawData, rawReference);
    return info === undefined ? undefined : annotationReferenceData(info);
  },
  recoverFromBlock: recoverAnnotationReferenceFromBlock,
  context: {
    group: 'annotation',
    format(references) {
      const blocks = references.map((ref) => ref.serialized.trim()).filter((block) => block !== '');
      return blocks.length > 0 ? blocks.join('\n\n') : undefined;
    },
  },
};
