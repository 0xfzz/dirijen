import type { ReactNode } from 'react';
import type { FileKind } from '../../../shared/file-kind.ts';
import type { SessionFilesTextData } from '../../../shared/git-types.ts';

export interface FileRef {
  path: string;
  name: string;
  fileKind: FileKind;
  size?: number | undefined;
  mtimeMs?: number | undefined;
}

export interface FilePreviewAdapterContext {
  readonly file: FileRef;
  readonly inlineUrl: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly textData: SessionFilesTextData | null;
}

/** Pure matcher & text-fetching metadata for a pluggable file preview adapter. */
export interface FilePreviewAdapterSpec {
  readonly id: string;
  readonly wantsText: boolean;
  readonly supports: (file: FileRef) => boolean;
}

/** Pluggable preview renderer matched in registration order by `supports(file)`. */
export interface FilePreviewAdapter extends FilePreviewAdapterSpec {
  readonly render: (ctx: FilePreviewAdapterContext) => ReactNode;
}

export interface FilePreviewRegistry<TAdapter extends FilePreviewAdapterSpec = FilePreviewAdapter> {
  readonly adapters: readonly TAdapter[];
  readonly resolve: (file: FileRef) => TAdapter;
}

/** Create a file-preview adapter registry resolved in registration order with fallback. */
export function createFilePreviewRegistry<TAdapter extends FilePreviewAdapterSpec>(
  adapters: readonly TAdapter[],
  fallback: TAdapter,
): FilePreviewRegistry<TAdapter> {
  return {
    adapters,
    resolve(file) {
      return adapters.find((adapter) => adapter.supports(file)) ?? fallback;
    },
  };
}

export const defaultFilePreviewSpecs = {
  image: {
    id: 'image',
    wantsText: false,
    supports: (file) => file.fileKind === 'image',
  },
  media: {
    id: 'media',
    wantsText: false,
    supports: (file) => file.fileKind === 'audio' || file.fileKind === 'video',
  },
  pdf: {
    id: 'pdf',
    wantsText: false,
    supports: (file) => file.fileKind === 'pdf',
  },
  text: {
    id: 'text',
    wantsText: true,
    supports: (file) => file.fileKind === 'text',
  },
  csv: {
    id: 'csv',
    wantsText: true,
    supports: (file) => file.fileKind === 'csv',
  },
  markdown: {
    id: 'markdown',
    wantsText: true,
    supports: (file) => file.fileKind === 'markdown',
  },
} as const satisfies Readonly<Record<string, FilePreviewAdapterSpec>>;

export const unsupportedFilePreviewSpec: FilePreviewAdapterSpec = {
  id: 'unsupported',
  wantsText: false,
  supports: () => true,
};

export function formatBytes(size: number | undefined): string {
  if (size === undefined) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatMtime(mtimeMs: number | undefined): string {
  if (mtimeMs === undefined || mtimeMs === 0) return '';
  return new Date(mtimeMs).toLocaleString();
}

export function kindLabel(fileKind: FileKind): string {
  switch (fileKind) {
    case 'text':
      return 'Source';
    case 'markdown':
      return 'Markdown';
    case 'image':
      return 'Image';
    case 'pdf':
      return 'PDF';
    case 'audio':
      return 'Audio';
    case 'video':
      return 'Video';
    case 'document':
      return 'Document';
    case 'spreadsheet':
      return 'Spreadsheet';
    case 'presentation':
      return 'Presentation';
    case 'csv':
      return 'CSV';
    default:
      return 'Binary';
  }
}
