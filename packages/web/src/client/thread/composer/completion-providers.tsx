import type { ReactNode } from 'react';
import { renderFileGlyph } from '@/components/attachment-strip.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import type { Command, FsFileEntry, Session } from '../../../shared/api.ts';
import type { SystemApi } from '../../lib/api.ts';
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
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="font-mono text-ui-xs font-medium text-foreground">/{command.name}</span>
          {command.input?.hint ? (
            <span className="truncate font-mono text-ui-2xs text-muted-foreground">{command.input.hint}</span>
          ) : null}
        </span>
        {command.description ? (
          <span className="min-w-0 truncate text-ui-2xs text-muted-foreground">{command.description}</span>
        ) : null}
      </>
    ),
  };
}

export function createWorkspaceFileProvider(
  client: Pick<SystemApi, 'fsFiles'>,
  session: Pick<Session, 'cwd' | 'workspaceId'> | undefined,
  onQueryResolved?: (query: string) => void,
): CompletionProvider<FsFileEntry> {
  return {
    ...createWorkspaceFileProviderLogic(client, session, onQueryResolved),
    renderItem: (file) => {
      const parent = parentDirOf(file.relPath);
      return (
        <>
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/50 bg-muted/60 text-muted-foreground">
              {renderFileGlyph({ name: file.name }, 14)}
            </span>
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-ui-xs font-medium text-foreground">{file.name}</span>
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
