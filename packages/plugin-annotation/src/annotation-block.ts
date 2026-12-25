/**
 * Shared annotation prompt-block schema: the single typed writer/reader pair
 * consumed by `renderAnnotationContext` and legacy block recovery.
 */
import {
  createDirijenBlockPrompt,
  createDirijenCustomBlock,
  type DirijenBlockPrompt,
  type DirijenPromptBlockData,
} from '@dirijen/web-sdk';

export const ANNOTATION_BLOCK_SCHEMA = {
  slug: 'annotation',
  tag: 'dirijen_annotation',
  children: {
    image: 'annotated-image',
    mark: 'mark',
    note: 'note',
  },
  attrs: {
    surface: 'surface',
    image: 'image',
    capturedAt: 'captured-at',
    title: 'title',
    target: 'target',
    url: 'url',
    viewport: 'viewport',
    resolution: 'resolution',
    model: 'model',
    serial: 'serial',
    android: 'android',
    androidVersion: 'android-version',
    packageName: 'package-name',
    name: 'name',
    path: 'path',
    attachmentId: 'attachment-id',
    mediaType: 'media-type',
    note: 'note',
  },
} as const;

export interface AnnotationBlockAttachment {
  readonly name: string;
  readonly path: string;
  readonly attachmentId: string;
  readonly mediaType: string;
}

export interface AnnotationBlockInput {
  readonly surface: string;
  readonly imageName: string;
  readonly capturedAt: string;
  readonly attributes?: Readonly<Record<string, string | undefined>> | undefined;
  readonly attachment: AnnotationBlockAttachment;
  readonly marks?: readonly Readonly<Record<string, string | number>>[] | undefined;
  readonly note?: string | undefined;
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Build the typed `<dirijen_annotation>` prompt block from validated inputs. */
export function buildAnnotationBlock(input: AnnotationBlockInput): DirijenBlockPrompt {
  const attributes: Record<string, string> = {
    [ANNOTATION_BLOCK_SCHEMA.attrs.surface]: input.surface,
    [ANNOTATION_BLOCK_SCHEMA.attrs.image]: input.imageName,
  };
  for (const [key, value] of Object.entries(input.attributes ?? {})) {
    if (value !== undefined && value !== '') attributes[key] = value;
  }
  attributes[ANNOTATION_BLOCK_SCHEMA.attrs.capturedAt] = input.capturedAt;

  const block = createDirijenBlockPrompt(ANNOTATION_BLOCK_SCHEMA.slug, {
    attributes,
    indent: '  ',
  });
  createDirijenCustomBlock(block, ANNOTATION_BLOCK_SCHEMA.children.image, {
    attributes: {
      [ANNOTATION_BLOCK_SCHEMA.attrs.name]: input.attachment.name,
      [ANNOTATION_BLOCK_SCHEMA.attrs.path]: input.attachment.path,
      [ANNOTATION_BLOCK_SCHEMA.attrs.attachmentId]: input.attachment.attachmentId,
      [ANNOTATION_BLOCK_SCHEMA.attrs.mediaType]: input.attachment.mediaType,
    },
  });
  for (const mark of input.marks ?? []) {
    createDirijenCustomBlock(block, ANNOTATION_BLOCK_SCHEMA.children.mark, { attributes: mark });
  }
  const note = input.note?.trim() ?? '';
  if (note !== '') {
    createDirijenCustomBlock(block, ANNOTATION_BLOCK_SCHEMA.children.note, { body: escapeText(note) });
  }
  return block;
}

/** Serialize the typed annotation block into its prompt-context text form. */
export function serializeAnnotationBlock(input: AnnotationBlockInput): string {
  return buildAnnotationBlock(input).render();
}

export interface ParsedAnnotationMark {
  readonly attributes: Readonly<Record<string, string>>;
}

export interface ParsedAnnotationImage {
  readonly name?: string | undefined;
  readonly path: string;
  readonly attachmentId?: string | undefined;
  readonly mediaType?: string | undefined;
}

export interface ParsedAnnotationBlock {
  readonly surface: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly image: ParsedAnnotationImage;
  readonly marks: readonly ParsedAnnotationMark[];
  readonly notes: readonly string[];
}

function optionalAttribute(attributes: Readonly<Record<string, string>>, key: string): string | undefined {
  const value = attributes[key];
  return value === undefined ? undefined : value;
}

/**
 * Parse a already-decoded `<dirijen_annotation>` block into its typed schema
 * shape. Returns `null` for a different slug, a blank surface, or a missing
 * `annotated-image` child so recovery can reject malformed legacy blocks.
 */
export function parseAnnotationBlock(block: DirijenPromptBlockData): ParsedAnnotationBlock | null {
  if (block.slug !== ANNOTATION_BLOCK_SCHEMA.slug) return null;
  const surface = block.attributes[ANNOTATION_BLOCK_SCHEMA.attrs.surface]?.trim() ?? '';
  if (surface === '') return null;
  const image = block.children.find((child) => child.tag === ANNOTATION_BLOCK_SCHEMA.children.image);
  if (image === undefined) return null;
  const imageAttrs = image.attributes;
  const name = optionalAttribute(imageAttrs, ANNOTATION_BLOCK_SCHEMA.attrs.name);
  const attachmentId = optionalAttribute(imageAttrs, ANNOTATION_BLOCK_SCHEMA.attrs.attachmentId);
  const mediaType = optionalAttribute(imageAttrs, ANNOTATION_BLOCK_SCHEMA.attrs.mediaType);
  const marks: ParsedAnnotationMark[] = block.children
    .filter((child) => child.tag === ANNOTATION_BLOCK_SCHEMA.children.mark)
    .map((child) => ({ attributes: child.attributes }));
  const notes: string[] = block.children
    .filter((child) => child.tag === ANNOTATION_BLOCK_SCHEMA.children.note)
    .map((child) => child.body ?? '');
  return {
    surface,
    attributes: block.attributes,
    image: {
      path: imageAttrs[ANNOTATION_BLOCK_SCHEMA.attrs.path] ?? '',
      ...(name !== undefined ? { name } : {}),
      ...(attachmentId !== undefined ? { attachmentId } : {}),
      ...(mediaType !== undefined ? { mediaType } : {}),
    },
    marks,
    notes,
  };
}
