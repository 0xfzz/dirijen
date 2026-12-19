import type { Command, FsFileEntry, Session } from '@dirijen/web-sdk';
import type { SystemApi } from '@dirijen/web-sdk/client';
import { Badge, renderFileGlyph } from '@dirijen/web-sdk/ui';
import { FolderSimple } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import {
  type CompletionApplyResult,
  type CompletionMatch,
  type CompletionProviderLogic,
  createSlashCommandProviderLogic,
  createWorkspaceFileProviderLogic,
  findMentionMatch,
  findSlashMatch,
  parentDirOf,
} from './completion-logic.ts';

export type { CompletionApplyResult, CompletionMatch, CompletionProviderLogic };
export { findMentionMatch, findSlashMatch, parentDirOf };

/**
 * Pluggable autocomplete provider for the composer input (e.g. `/` commands, `@` files).
 */
export interface CompletionProvider<TItem> extends CompletionProviderLogic<TItem> {
  readonly renderItem: (item: TItem) => ReactNode;
}

export function createSlashCommandProvider(commands: readonly Command[]): CompletionProvider<Command> {
  return {
    ...createSlashCommandProviderLogic(commands),
    renderItem: (command) => (
      <>
        <span
          className={
            command.description
              ? 'flex min-w-0 max-w-3/5 shrink-0 items-baseline gap-1.5 overflow-hidden'
              : 'flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden'
          }
        >
          <span className="max-w-full shrink-0 truncate font-mono text-ui-xs font-medium text-foreground">
            /{command.name}
          </span>
          {command.input?.hint ? (
            <span className="min-w-0 truncate font-mono text-ui-2xs text-muted-foreground">
              {command.input.hint}
            </span>
          ) : null}
        </span>
        {command.description ? (
          <span className="min-w-0 flex-1 truncate text-right text-ui-2xs text-muted-foreground">
            {command.description}
          </span>
        ) : null}
      </>
    ),
  };
}

export function createWorkspaceFileProvider(
  client: Pick<SystemApi, 'fsFiles'>,
  session: Pick<Session, 'cwd' | 'workspaceId'> | undefined,
  onQueryResolved?: (query: string) => void,
  onSelect?: (file: FsFileEntry) => void,
): CompletionProvider<FsFileEntry> {
  return {
    ...createWorkspaceFileProviderLogic(client, session, onQueryResolved, onSelect),
    renderItem: (file) => {
      const parent = parentDirOf(file.relPath.replace(/[\\/]+$/, ''));
      const isDirectory = file.kind === 'directory';
      const name = isDirectory ? `${file.name.replace(/[\\/]+$/, '')}/` : file.name;
      return (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-muted/60 text-muted-foreground">
              {isDirectory ? (
                <FolderSimple size={14} className="text-primary/80" aria-hidden="true" />
              ) : (
                renderFileGlyph({ name: file.name }, 14)
              )}
            </span>
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-ui-xs font-medium text-foreground">{name}</span>
              {parent !== '' ? (
                <span className="min-w-0 truncate font-mono text-ui-2xs text-muted-foreground">{parent}</span>
              ) : null}
            </span>
          </span>
          {file.rootLabel ? (
            <Badge variant="outline" size="sm" className="shrink-0">
              {file.rootLabel}
            </Badge>
          ) : null}
        </>
      );
    },
  };
}
