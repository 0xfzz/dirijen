import { classifyFile } from '@dirijen/web-sdk';
import type { ReactNode } from 'react';
import { ArchivePreview } from './archive-preview.tsx';
import { BinaryHexPreview } from './binary-preview.tsx';
import { EmailPreview } from './email-preview.tsx';
import { ImagePreview } from './image-preview.tsx';
import { PdfPreview } from './pdf-preview.tsx';
import type { FileRef } from './types.tsx';
import type { UniversalViewerEngine, UniversalViewerRenderProps } from './universal-viewer-port.ts';

type BuiltinCategory = 'pdf' | 'image' | 'archive' | 'email' | 'binary';

/** Explicit binary formats the built-in hex inspector accepts without sniffing. */
const BINARY_EXTENSIONS = new Set([
  '.bin',
  '.wasm',
  '.exe',
  '.so',
  '.dylib',
  '.dll',
  '.o',
  '.a',
  '.class',
  '.pyc',
  '.dat',
  '.raw',
]);

function resolveBuiltinCategory(filename: string, typeOverride?: string): BuiltinCategory | null {
  if (typeOverride === 'binary') return 'binary';
  const lower = filename.toLowerCase();
  if (lower.endsWith('.tar.gz')) return 'archive';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = lower.slice(dot);
  const kind = classifyFile(filename);
  if (kind === 'pdf' || kind === 'image' || kind === 'archive') return kind;
  if (ext === '.svg') return 'image';
  if (ext === '.eml') return 'email';
  return BINARY_EXTENSIONS.has(ext) ? 'binary' : null;
}

const CATEGORY_RENDERERS: Readonly<
  Record<BuiltinCategory, (props: UniversalViewerRenderProps & { readonly fileRef: FileRef }) => ReactNode>
> = {
  pdf: ({ fileRef, url, downloadUrl, mentionLabel }) => (
    <PdfPreview file={fileRef} url={url} downloadUrl={downloadUrl} mentionLabel={mentionLabel} />
  ),
  image: ({ fileRef, url, filename, downloadUrl, mentionLabel }) => (
    <ImagePreview
      file={fileRef}
      url={url}
      name={filename}
      downloadUrl={downloadUrl}
      mentionLabel={mentionLabel}
    />
  ),
  archive: ({ fileRef, url, downloadUrl, mentionLabel }) => (
    <ArchivePreview file={fileRef} url={url} downloadUrl={downloadUrl} mentionLabel={mentionLabel} />
  ),
  email: ({ fileRef, url, downloadUrl, mentionLabel }) => (
    <EmailPreview file={fileRef} url={url} downloadUrl={downloadUrl} mentionLabel={mentionLabel} />
  ),
  binary: ({ fileRef, url, downloadUrl, mentionLabel }) => (
    <BinaryHexPreview file={fileRef} url={url} downloadUrl={downloadUrl} mentionLabel={mentionLabel} />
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
      path: props.path,
      size: props.size,
      fileKind: classifyFile(props.path),
    };
    const renderCategory = CATEGORY_RENDERERS[category];
    return renderCategory({ ...props, fileRef });
  },
};
