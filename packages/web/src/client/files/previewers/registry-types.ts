import type { FileKind, SessionFilesTextData } from '@dirijen/web-sdk';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import type { ReactNode } from 'react';

export interface FileRef {
  path: string;
  name: string;
  fileKind: FileKind;
  size?: number | undefined;
  mtimeMs?: number | undefined;
}

export interface FilePreviewAdapterContext {
  readonly sessionId?: string | undefined;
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
  return formatFileSize(size, { empty: '—', preciseKb: true }) ?? '—';
}

export function formatMtime(mtimeMs: number | undefined): string {
  if (mtimeMs === undefined || mtimeMs === 0) return '';
  return new Date(mtimeMs).toLocaleString();
}

export type FileKindIconName =
  | 'code'
  | 'text'
  | 'image'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'csv'
  | 'archive';

export interface FileKindMetaEntry {
  readonly label: string;
  readonly icon: FileKindIconName;
}

/** Single declarative metadata table for every `FileKind` label and icon. */
export const FILE_KIND_META: Readonly<Record<FileKind, FileKindMetaEntry>> = {
  text: { label: 'Source', icon: 'code' },
  markdown: { label: 'Markdown', icon: 'text' },
  image: { label: 'Image', icon: 'image' },
  pdf: { label: 'PDF', icon: 'pdf' },
  audio: { label: 'Audio', icon: 'audio' },
  video: { label: 'Video', icon: 'video' },
  document: { label: 'Document', icon: 'document' },
  spreadsheet: { label: 'Spreadsheet', icon: 'spreadsheet' },
  presentation: { label: 'Presentation', icon: 'presentation' },
  csv: { label: 'CSV', icon: 'csv' },
  archive: { label: 'Archive', icon: 'archive' },
  binary: { label: 'Binary', icon: 'text' },
};

export function kindLabel(fileKind: FileKind): string {
  return (FILE_KIND_META[fileKind] ?? FILE_KIND_META.binary).label;
}
