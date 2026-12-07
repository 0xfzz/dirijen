import type { FileKind } from '@dirijen/web-sdk';
import {
  FileArchive,
  FileAudio,
  FileCode,
  FileCsv,
  FileDoc,
  FileImage,
  FilePdf,
  FilePpt,
  FileText,
  FileVideo,
  FileXls,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  type FilePreviewAdapter,
  type FilePreviewAdapterContext,
  type FilePreviewAdapterSpec,
  type FilePreviewRegistry,
  type FileRef,
  formatBytes,
  formatMtime,
  kindLabel,
  unsupportedFilePreviewSpec,
} from './registry-types.ts';

export type {
  FilePreviewAdapter,
  FilePreviewAdapterContext,
  FilePreviewAdapterSpec,
  FilePreviewRegistry,
  FileRef,
};
export {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  formatBytes,
  formatMtime,
  kindLabel,
  unsupportedFilePreviewSpec,
};

export function fileKindIcon(fileKind: FileKind | undefined, size = 15): ReactNode {
  switch (fileKind) {
    case 'image':
      return <FileImage size={size} aria-hidden="true" />;
    case 'pdf':
      return <FilePdf size={size} aria-hidden="true" />;
    case 'audio':
      return <FileAudio size={size} aria-hidden="true" />;
    case 'video':
      return <FileVideo size={size} aria-hidden="true" />;
    case 'document':
      return <FileDoc size={size} aria-hidden="true" />;
    case 'spreadsheet':
      return <FileXls size={size} aria-hidden="true" />;
    case 'presentation':
      return <FilePpt size={size} aria-hidden="true" />;
    case 'csv':
      return <FileCsv size={size} aria-hidden="true" />;
    case 'markdown':
      return <FileText size={size} aria-hidden="true" />;
    case 'text':
      return <FileCode size={size} aria-hidden="true" />;
    case 'archive':
      return <FileArchive size={size} aria-hidden="true" />;
    default:
      return <FileText size={size} aria-hidden="true" />;
  }
}
