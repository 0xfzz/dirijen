/**
 * Annotation-specific prompt-reference contract, builder, wire sanitizer, and
 * kind registration spec. This lives in the optional annotation toolkit so the
 * host SDK/core stays completely annotation-agnostic: the plugin server module
 * registers this spec through `ctx.promptReferences.register(...)`.
 */
import {
  attachmentPreviewUrl,
  buildPromptReference,
  type DirijenPromptBlockData,
  formatIdentifierLabel,
  isRecord,
  normalizeAttachmentId,
  normalizeWorkspaceAttachmentPath,
  type PromptReference,
  type PromptReferenceBlockRecovery,
  type PromptReferenceData,
  type PromptReferenceKindSpec,
} from '@dirijen/web-sdk';
import { ANNOTATION_BLOCK_SCHEMA, parseAnnotationBlock } from './annotation-block.ts';
import { createRefCountedRegistration } from './plugin-runtime.ts';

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

/** Validation caps shared by wire sanitization, block recovery, and reference UI. */
export const ANNOTATION_REFERENCE_LIMITS = {
  surface: 64,
  markCount: 9999,
  target: 240,
  url: 2048,
  note: 1000,
  notes: 12,
  visibleNotes: 4,
} as const;

/** Format a surface identifier consistently for annotation labels and recovery. */
export function annotationSurfaceLabel(surface: string): string {
  const label = formatIdentifierLabel(surface);
  if (label === '') return 'Annotation';
  return /\bannotation$/i.test(label) ? label : `${label} annotation`;
}

function sanitizeAnnotationReferenceInfo(
  raw: unknown,
  options: { readonly trustPreviewUrl: boolean },
): AnnotationReferenceInfo | undefined {
  if (!isRecord(raw)) return undefined;
  const surface =
    typeof raw['surface'] === 'string'
      ? raw['surface'].trim().slice(0, ANNOTATION_REFERENCE_LIMITS.surface)
      : '';
  if (surface === '') return undefined;
  const rawMarkCount = raw['markCount'];
  const markCount =
    typeof rawMarkCount === 'number' && Number.isFinite(rawMarkCount)
      ? Math.max(0, Math.min(ANNOTATION_REFERENCE_LIMITS.markCount, Math.trunc(rawMarkCount)))
      : 0;
  const target =
    typeof raw['target'] === 'string' && raw['target'].trim() !== ''
      ? raw['target'].trim().slice(0, ANNOTATION_REFERENCE_LIMITS.target)
      : undefined;
  const url =
    typeof raw['url'] === 'string' && raw['url'].trim() !== ''
      ? raw['url'].trim().slice(0, ANNOTATION_REFERENCE_LIMITS.url)
      : undefined;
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
        .map((note) => note.trim().slice(0, ANNOTATION_REFERENCE_LIMITS.note))
        .filter((note) => note !== '')
        .slice(0, ANNOTATION_REFERENCE_LIMITS.notes)
    : [];
  const rawAttachmentId = typeof raw['attachmentId'] === 'string' ? raw['attachmentId'].trim() : '';
  const attachmentId = normalizeAttachmentId(rawAttachmentId);
  const rawPreviewUrl =
    options.trustPreviewUrl && typeof raw['previewUrl'] === 'string' && raw['previewUrl'].trim() !== ''
      ? raw['previewUrl'].trim().slice(0, ANNOTATION_REFERENCE_LIMITS.url)
      : undefined;
  const previewUrl =
    options.trustPreviewUrl && rawPreviewUrl !== undefined
      ? rawPreviewUrl
      : attachmentId !== undefined
        ? attachmentPreviewUrl(attachmentId)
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
  const parsed = parseAnnotationBlock(block);
  if (parsed === null) return null;
  const path = normalizeWorkspaceAttachmentPath(parsed.image.path);
  if (path === null) return null;
  const attrs = parsed.attributes;
  const imageName =
    parsed.image.name?.trim() ||
    attrs[ANNOTATION_BLOCK_SCHEMA.attrs.image]?.trim() ||
    path.slice(path.lastIndexOf('/') + 1);
  const attachmentId = parsed.image.attachmentId?.trim() || undefined;
  const title =
    attrs[ANNOTATION_BLOCK_SCHEMA.attrs.title]?.trim() ||
    attrs[ANNOTATION_BLOCK_SCHEMA.attrs.target]?.trim() ||
    '';
  const url = attrs[ANNOTATION_BLOCK_SCHEMA.attrs.url]?.trim() || '';
  const model = attrs[ANNOTATION_BLOCK_SCHEMA.attrs.model]?.trim() || '';
  const serial = attrs[ANNOTATION_BLOCK_SCHEMA.attrs.serial]?.trim() || '';
  const androidVersion =
    attrs[ANNOTATION_BLOCK_SCHEMA.attrs.android]?.trim() ||
    attrs[ANNOTATION_BLOCK_SCHEMA.attrs.androidVersion]?.trim() ||
    '';
  const surfaceLabel = formatIdentifierLabel(parsed.surface);
  const label = title || model || serial || hostnameOf(url) || imageName || surfaceLabel || 'Annotation';
  const detail =
    title !== '' && url !== ''
      ? `${title} · ${url}`
      : url !== '' || title !== ''
        ? url || title
        : [serial, androidVersion !== '' ? `Android ${androidVersion}` : ''].filter(Boolean).join(' · ') ||
          label;
  const image =
    parseDimensionPair(attrs[ANNOTATION_BLOCK_SCHEMA.attrs.viewport]) ??
    parseDimensionPair(attrs[ANNOTATION_BLOCK_SCHEMA.attrs.resolution]);
  const notes: string[] = [];
  for (const mark of parsed.marks) {
    const note = mark.attributes[ANNOTATION_BLOCK_SCHEMA.attrs.note]?.trim();
    if (note !== undefined && note !== '') notes.push(note);
  }
  for (const rawNote of parsed.notes) {
    const note = rawNote.trim();
    if (note !== '') notes.push(note);
  }
  const info: AnnotationReferenceInfo = {
    surface: parsed.surface,
    target: label,
    ...(url !== '' ? { url } : {}),
    ...(image !== undefined ? { image } : {}),
    markCount: parsed.marks.length,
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
  blockSlug: ANNOTATION_BLOCK_SCHEMA.slug,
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

/** Narrow prompt-reference registry port accepted by annotation server plugins. */
export interface AnnotationPromptReferenceRegistry {
  register(spec: PromptReferenceKindSpec, options?: { readonly priority?: number | undefined }): () => void;
}

let registerPromptKindShared: ((registry: AnnotationPromptReferenceRegistry) => () => void) | null = null;

/**
 * Register the shared annotation prompt-reference kind once across active
 * annotation plugins; disposal is ref-counted per plugin lifecycle.
 */
export function registerAnnotationPromptReferenceKind(
  registry: AnnotationPromptReferenceRegistry,
): () => void {
  registerPromptKindShared ??= createRefCountedRegistration<AnnotationPromptReferenceRegistry>(
    (target) => target.register(annotationPromptReferenceKind),
    { sharedKey: 'annotationPromptReferenceKind' },
  );
  return registerPromptKindShared(registry);
}
