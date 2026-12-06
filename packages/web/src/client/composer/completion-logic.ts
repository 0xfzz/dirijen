import type { Command, FsFileEntry, Session } from '@dirijen/web-sdk';
import type { SystemApi } from '@dirijen/web-sdk/client';

export interface CompletionMatch {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface CompletionApplyResult {
  readonly text: string;
  readonly caret: number;
}

/** Non-visual contract for a pluggable composer autocomplete provider. */
export interface CompletionProviderLogic<TItem> {
  readonly id: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly shortcutHint: string;
  readonly maxHeightClass?: string;
  readonly debounceMs?: number;
  readonly keyOf: (item: TItem) => string;
  readonly match: (text: string, cursor: number) => CompletionMatch | null;
  readonly loadItems: (
    match: CompletionMatch,
    signal?: AbortSignal,
  ) => Promise<readonly TItem[]> | readonly TItem[];
  readonly emptyMessage: (loading: boolean) => string;
  readonly shouldAcceptTabOrEnter?: (item: TItem, text: string) => boolean;
  readonly apply: (item: TItem, match: CompletionMatch, text: string) => CompletionApplyResult;
}

export function findMentionMatch(value: string, cursor: number): CompletionMatch | null {
  if (cursor < 1 || cursor > value.length) return null;
  let tokenStart = cursor;
  while (tokenStart > 0 && !/\s/.test(value[tokenStart - 1] as string)) {
    tokenStart -= 1;
  }
  const token = value.slice(tokenStart, cursor);
  const atOffset = token.lastIndexOf('@');
  if (atOffset < 0) return null;
  const atIndex = tokenStart + atOffset;
  const prevChar = atIndex > 0 ? (value[atIndex - 1] as string) : '';
  if (prevChar !== '' && !/[\s([{'"`,]/.test(prevChar)) return null;
  return {
    start: atIndex,
    end: cursor,
    query: value.slice(atIndex + 1, cursor),
  };
}

export function findSlashMatch(value: string, hasCommands: boolean): CompletionMatch | null {
  if (!hasCommands || !value.startsWith('/') || value.includes('\n') || /\s/.test(value)) {
    return null;
  }
  return {
    start: 0,
    end: value.length,
    query: value.slice(1).toLowerCase(),
  };
}

export function parentDirOf(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx > 0 ? relPath.slice(0, idx) : '';
}

export function createSlashCommandProviderLogic(
  commands: readonly Command[],
): CompletionProviderLogic<Command> {
  return {
    id: 'slash',
    label: 'Commands',
    ariaLabel: 'Slash commands',
    shortcutHint: 'Tab · Enter',
    maxHeightClass: 'max-h-60',
    keyOf: (cmd) => cmd.name,
    match: (text) => findSlashMatch(text, commands.length > 0),
    loadItems: (match) => {
      const q = match.query;
      return commands
        .filter((cmd) => cmd.name.toLowerCase().includes(q) || cmd.description.toLowerCase().includes(q))
        .slice(0, 8);
    },
    emptyMessage: () => '',
    shouldAcceptTabOrEnter: (cmd, text) => text.trim() !== `/${cmd.name}`,
    apply: (command) => {
      const suffix = command.input ? ' ' : '';
      const nextText = `/${command.name}${suffix}`;
      return { text: nextText, caret: nextText.length };
    },
  };
}

export function createWorkspaceFileProviderLogic(
  client: Pick<SystemApi, 'fsFiles'>,
  session: Pick<Session, 'cwd' | 'workspaceId'> | undefined,
  onQueryResolved?: (query: string) => void,
): CompletionProviderLogic<FsFileEntry> {
  return {
    id: 'files',
    label: 'Workspace files',
    ariaLabel: 'Workspace files',
    shortcutHint: '↑↓ · Enter',
    maxHeightClass: 'max-h-64',
    debounceMs: 75,
    keyOf: (file) => file.fullPath,
    match: (text, cursor) => (session?.cwd === undefined ? null : findMentionMatch(text, cursor)),
    loadItems: async (match) => {
      if (session?.cwd === undefined) return [];
      const res = await client.fsFiles({
        cwd: session.cwd,
        ...(session.workspaceId ? { workspaceId: session.workspaceId } : {}),
        ...(match.query ? { q: match.query } : {}),
        limit: 12,
      });
      onQueryResolved?.(res.query);
      return res.files;
    },
    emptyMessage: (loading) => (loading ? 'Searching workspace files…' : 'No matching files found.'),
    apply: (file, match, text) => {
      const before = text.slice(0, match.start);
      const after = text.slice(match.end);
      const token = `@${file.mentionPath}`;
      const insertion = after === '' || !/^\s/.test(after) ? `${token} ` : token;
      return {
        text: `${before}${insertion}${after}`,
        caret: before.length + insertion.length,
      };
    },
  };
}
