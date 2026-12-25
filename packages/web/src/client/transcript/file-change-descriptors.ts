/**
 * One declarative table for file-change presentation.
 *
 * Diff cards and tool bodies both render change icons, labels, and badge tones;
 * keeping them in one table means a change kind can never pick a different icon
 * or tone depending on which surface drew it.
 */
import type { ToolFileChange } from '@dirijen/web-sdk';
import { FileMinus, FilePlus, FileText, PencilSimple } from '@phosphor-icons/react';
import type { ComponentType } from 'react';
import { lookupDescriptor, lookupDescriptorOrUndefined } from './descriptor-utils.ts';

export type FileChangeKind = ToolFileChange['change'];
export type FileChangeBadgeVariant = 'success-subtle' | 'destructive-subtle' | 'info-subtle' | 'outline';
export type FileChangeIcon = ComponentType<{
  size?: number;
  className?: string;
  'aria-hidden'?: boolean;
}>;

export interface FileChangeDescriptor {
  readonly kind: FileChangeKind | 'unknown';
  readonly label: string;
  readonly badgeVariant: FileChangeBadgeVariant;
  readonly icon: FileChangeIcon;
  readonly iconClass: string;
}

/** Fallback for malformed/omitted wire change kinds (`undefined` → “changed”). */
export const UNKNOWN_FILE_CHANGE_DESCRIPTOR: FileChangeDescriptor = {
  kind: 'unknown',
  label: 'changed',
  badgeVariant: 'outline',
  icon: FileText,
  iconClass: 'text-muted-foreground',
};

export const FILE_CHANGE_DESCRIPTORS: Readonly<Record<FileChangeKind, FileChangeDescriptor>> = {
  create: {
    kind: 'create',
    label: 'added',
    badgeVariant: 'success-subtle',
    icon: FilePlus,
    iconClass: 'text-positive',
  },
  edit: {
    kind: 'edit',
    label: 'edited',
    badgeVariant: 'info-subtle',
    icon: PencilSimple,
    iconClass: 'text-info',
  },
  delete: {
    kind: 'delete',
    label: 'deleted',
    badgeVariant: 'destructive-subtle',
    icon: FileMinus,
    iconClass: 'text-destructive',
  },
  move: {
    kind: 'move',
    label: 'moved',
    badgeVariant: 'outline',
    icon: PencilSimple,
    iconClass: 'text-info',
  },
};

export const FILE_CHANGE_KINDS = Object.values(FILE_CHANGE_DESCRIPTORS).map((descriptor) => descriptor.kind);

export function fileChangeDescriptor(kind: FileChangeKind): FileChangeDescriptor {
  return lookupDescriptor(FILE_CHANGE_DESCRIPTORS, kind, 'file change kind');
}

/** Lenient lookup for untrusted/omitted wire values; unknown shapes stay renderable. */
export function resolveFileChangeDescriptor(kind: string | undefined): FileChangeDescriptor {
  if (kind === undefined) return UNKNOWN_FILE_CHANGE_DESCRIPTOR;
  return lookupDescriptorOrUndefined(FILE_CHANGE_DESCRIPTORS, kind) ?? UNKNOWN_FILE_CHANGE_DESCRIPTOR;
}
