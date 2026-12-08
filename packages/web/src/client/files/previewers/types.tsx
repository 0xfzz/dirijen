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
import type { ComponentType, ReactNode } from 'react';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  FILE_KIND_META,
  type FileKindIconName,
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
  FILE_KIND_META,
  formatBytes,
  formatMtime,
  kindLabel,
  unsupportedFilePreviewSpec,
};

const FILE_KIND_ICONS: Readonly<
  Record<FileKindIconName, ComponentType<{ size?: number; 'aria-hidden'?: boolean }>>
> = {
  code: FileCode,
  text: FileText,
  image: FileImage,
  pdf: FilePdf,
  audio: FileAudio,
  video: FileVideo,
  document: FileDoc,
  spreadsheet: FileXls,
  presentation: FilePpt,
  csv: FileCsv,
  archive: FileArchive,
};

export function fileKindIcon(fileKind: FileKind | undefined, size = 15): ReactNode {
  const entry =
    fileKind !== undefined ? (FILE_KIND_META[fileKind] ?? FILE_KIND_META.binary) : FILE_KIND_META.binary;
  const Icon = FILE_KIND_ICONS[entry.icon];
  return <Icon size={size} aria-hidden={true} />;
}
