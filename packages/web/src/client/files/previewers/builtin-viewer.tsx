import type { ReactNode } from 'react';
import { ArchivePreview } from './archive-preview.tsx';
import { BinaryHexPreview } from './binary-preview.tsx';
import { EmailPreview } from './email-preview.tsx';
import { ImagePreview } from './image-preview.tsx';
import { PdfPreview } from './pdf-preview.tsx';
import type { FileRef } from './types.tsx';
import type { UniversalViewerEngine, UniversalViewerRenderProps } from './universal-viewer-port.ts';

type BuiltinCategory = 'pdf' | 'image' | 'archive' | 'email' | 'binary';

const EXTENSION_CATEGORY: Readonly<Record<string, BuiltinCategory>> = {
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.avif': 'image',
  '.bmp': 'image',
  '.ico': 'image',
  '.svg': 'image',
  '.zip': 'archive',
  '.tar': 'archive',
  '.tgz': 'archive',
  '.gz': 'archive',
  '.eml': 'email',
  '.bin': 'binary',
  '.wasm': 'binary',
  '.exe': 'binary',
  '.so': 'binary',
  '.dylib': 'binary',
  '.dll': 'binary',
  '.o': 'binary',
  '.a': 'binary',
  '.class': 'binary',
  '.pyc': 'binary',
  '.dat': 'binary',
  '.raw': 'binary',
};

function resolveBuiltinCategory(filename: string, typeOverride?: string): BuiltinCategory | null {
  if (typeOverride === 'binary') return 'binary';
  const lower = filename.toLowerCase();
  if (lower.endsWith('.tar.gz')) return 'archive';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return null;
  return EXTENSION_CATEGORY[lower.slice(dot)] ?? null;
}

const CATEGORY_RENDERERS: Readonly<
  Record<
    BuiltinCategory,
    (
      props: UniversalViewerRenderProps & { readonly fileRef: FileRef; readonly mentionLabel: string },
    ) => ReactNode
  >
> = {
  pdf: ({ fileRef, url, mentionLabel }) => (
    <PdfPreview file={fileRef} url={url} downloadUrl={url} mentionLabel={mentionLabel} />
  ),
  image: ({ fileRef, url, filename, mentionLabel }) => (
    <ImagePreview file={fileRef} url={url} name={filename} downloadUrl={url} mentionLabel={mentionLabel} />
  ),
  archive: ({ fileRef, url, mentionLabel }) => (
    <ArchivePreview file={fileRef} url={url} downloadUrl={url} mentionLabel={mentionLabel} />
  ),
  email: ({ fileRef, url, mentionLabel }) => (
    <EmailPreview file={fileRef} url={url} downloadUrl={url} mentionLabel={mentionLabel} />
  ),
  binary: ({ fileRef, url, mentionLabel }) => (
    <BinaryHexPreview file={fileRef} url={url} downloadUrl={url} mentionLabel={mentionLabel} />
  ),
};

/**
 * Lightweight, zero-bloat built-in `UniversalViewerEngine` covering PDFs, images,
 * archives, emails, and binary hex without external WASM or vendor asset trees.
 */
export const builtinUniversalViewerEngine: UniversalViewerEngine = {
  id: 'builtin',
  async supportsFilename(filename: string): Promise<boolean> {
    return resolveBuiltinCategory(filename) !== null;
  },
  render(props: UniversalViewerRenderProps): ReactNode {
    const category = resolveBuiltinCategory(props.filename, props.typeOverride);
    if (category === null) return null;

    const fileRef: FileRef = {
      name: props.filename,
      path: props.filename,
      size: props.size,
      fileKind: category === 'pdf' ? 'pdf' : category === 'image' ? 'image' : 'binary',
    };
    const renderCategory = CATEGORY_RENDERERS[category];
    return renderCategory({ ...props, fileRef, mentionLabel: props.filename });
  },
};
