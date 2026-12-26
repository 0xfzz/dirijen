import type { Command, FsFileEntry, PromptReference, Session } from '@dirijen/web-sdk';
import type {
  InputCompletionApplyResult,
  InputCompletionMatch,
  InputCompletionProvider,
  SystemApi,
} from '@dirijen/web-sdk/client';
import {
  fileMentionToken,
  findFileMentionMatch,
  findSessionMentionMatch,
  replaceMentionRange,
  sessionMentionToken,
  sessionSearchTerm,
} from './mention/grammar.ts';

export type { SessionMentionToken } from './mention/grammar.ts';
export {
  findSessionMentionMatch,
  findSessionMentionTokens,
  isSessionMentionQuery,
  sessionMentionSessionId,
  sessionMentionToken,
  sessionSearchTerm,
} from './mention/grammar.ts';

export type CompletionMatch = InputCompletionMatch;
export type CompletionApplyResult = InputCompletionApplyResult;

/** Non-visual contract for a pluggable composer autocomplete provider. */
export type CompletionProviderLogic<TItem> = Omit<InputCompletionProvider<TItem>, 'renderItem'> & {
  /**
   * Fired when an item is accepted (click or Enter/Tab), after `apply` has
   * computed the text edit. Providers whose accept must also register side
   * state (e.g. a session chip) hook here instead of wrapping the accept path.
   */
  readonly onAccept?: (item: TItem, match: CompletionMatch) => void;
};

/** File-mention match excluding session triggers. */
export function findMentionMatch(value: string, cursor: number): CompletionMatch | null {
  return findFileMentionMatch(value, cursor);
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
  onSelect?: (file: FsFileEntry) => void,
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
    apply: (file, match, text) =>
      replaceMentionRange(text, match.start, match.end, fileMentionToken(file.mentionPath)),
    ...(onSelect !== undefined ? { onAccept: (file) => onSelect(file) } : {}),
  };
}

// --- Session mentions -------------------------------------------------------
// Mirrors the frozen wire spec (parallel server/web-sdk work):
// `GET /api/sessions/search` -> SessionSearchHit[], and a `session`-kind
// PromptReference carrying {sessionId, adapterId, excerpt?} whose composed
// token is `@session:<label>`.

export interface SessionSearchSnippet {
  readonly seq?: number | undefined;
  readonly role?: string | undefined;
  readonly excerpt: string;
}

export interface SessionSearchHit {
  readonly sessionId: string;
  readonly adapterId: string;
  readonly title?: string | undefined;
  readonly cwd?: string | undefined;
  readonly updatedAt?: number | undefined;
  readonly nativeId?: string | null | undefined;
  readonly score?: number | undefined;
  readonly snippets?: readonly SessionSearchSnippet[] | undefined;
}

/** Narrow port the session provider searches through (HTTP or a test fake). */
export type SessionSearchFetcher = (
  query: string,
  opts?: { readonly limit?: number | undefined; readonly cwd?: string | undefined },
) => Promise<readonly SessionSearchHit[]>;

/**
 * A prompt reference to another session. `serialized` is intentionally only
 * the `@session:` token: the server resolves the referenced session's digest
 * on submit, so no excerpt/digest text is injected into the visible prompt
 * client-side. The first snippet rides along as `snippet` for the chip popover.
 */
export type SessionPromptReference = PromptReference & {
  readonly kind: 'session';
  readonly sessionId: string;
  readonly adapterId: string;
  readonly nativeId?: string | undefined;
  readonly cwd?: string | undefined;
};

export function buildSessionPromptReference(hit: SessionSearchHit): SessionPromptReference | null {
  const sessionId = hit.sessionId.trim();
  if (sessionId === '') return null;
  const label = hit.title?.trim() || hit.nativeId?.trim() || sessionId;
  const token = sessionMentionToken(label);
  const excerpt = hit.snippets?.[0]?.excerpt.trim() || undefined;
  const detail = hit.sessionId.startsWith('native:') && hit.nativeId ? hit.nativeId : sessionId;
  return {
    id: `session:${sessionId}`,
    kind: 'session',
    name: label,
    // `detail` is the chip tooltip/popover header: the stable session id.
    detail,
    token,
    path: sessionId,
    ...(hit.adapterId.trim() !== '' ? { context: hit.adapterId } : {}),
    sessionId,
    adapterId: hit.adapterId,
    ...(hit.sessionId.startsWith('native:') && hit.nativeId ? { nativeId: hit.nativeId } : {}),
    ...(hit.sessionId.startsWith('native:') && hit.cwd ? { cwd: hit.cwd } : {}),
    ...(excerpt !== undefined ? { excerpt, snippet: excerpt } : {}),
    serialized: token,
  };
}

/** Minimal known-session fields needed to build a mention hit or reference. */
export interface SessionMentionSource {
  readonly id: string;
  readonly adapterId: string;
  readonly title?: string | undefined;
  readonly cwd?: string | undefined;
  readonly updatedAt?: number | undefined;
  readonly nativeId?: string | null | undefined;
}

/**
 * Shape a known session (e.g. the active one) as a mention-provider hit.
 * `titleOverride` lets callers pass the same display title the sidebar row
 * shows, so sidebar/conversation-menu mentions match the manual `@session:`
 * picker instead of falling back to the raw session id.
 */
export function sessionToSessionSearchHit(
  session: SessionMentionSource,
  titleOverride?: string | undefined,
): SessionSearchHit {
  const title = titleOverride?.trim() || session.title?.trim();
  return {
    sessionId: session.id,
    adapterId: session.adapterId,
    ...(title !== undefined && title !== '' ? { title } : {}),
    ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
    ...(session.updatedAt !== undefined ? { updatedAt: session.updatedAt } : {}),
    ...(session.nativeId !== undefined ? { nativeId: session.nativeId } : {}),
  };
}

/** Build a session mention reference directly from a known session row. */
export function buildSessionPromptReferenceFromSession(
  session: SessionMentionSource,
  titleOverride?: string | undefined,
): SessionPromptReference | null {
  return buildSessionPromptReference(sessionToSessionSearchHit(session, titleOverride));
}

/**
 * The session fields of a reference, read defensively so persisted drafts
 * and plugin-built references without the fields simply read as non-session.
 */
export function sessionReferenceOf(
  reference: PromptReference,
): { readonly sessionId: string; readonly adapterId: string; readonly excerpt?: string | undefined } | null {
  const candidate = reference as PromptReference & {
    readonly sessionId?: unknown;
    readonly adapterId?: unknown;
    readonly excerpt?: unknown;
  };
  if (reference.kind !== 'session') return null;
  if (typeof candidate.sessionId !== 'string' || candidate.sessionId.trim() === '') return null;
  return {
    sessionId: candidate.sessionId,
    adapterId: typeof candidate.adapterId === 'string' ? candidate.adapterId : '',
    ...(typeof candidate.excerpt === 'string' && candidate.excerpt.trim() !== ''
      ? { excerpt: candidate.excerpt }
      : {}),
  };
}

export function isSessionPromptReference(reference: PromptReference): boolean {
  return sessionReferenceOf(reference) !== null;
}

/**
 * Validate an untrusted search response (array, or a `{hits}` wrapper) into
 * hits, dropping rows without a usable session id.
 */
export function parseSessionSearchHits(raw: unknown): SessionSearchHit[] {
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray((raw as { hits?: unknown }).hits)
      ? ((raw as { hits: unknown[] }).hits as unknown[])
      : [];
  const hits: SessionSearchHit[] = [];
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    const {
      sessionId,
      adapterId,
      title,
      cwd,
      updatedAt,
      nativeId,
      score,
      snippets: rawSnippets,
    } = row as Record<string, unknown>;
    if (typeof sessionId !== 'string' || sessionId.trim() === '') continue;
    const snippets: SessionSearchSnippet[] = [];
    if (Array.isArray(rawSnippets)) {
      for (const snippet of rawSnippets as unknown[]) {
        if (snippet === null || typeof snippet !== 'object') continue;
        const { seq, role, excerpt } = snippet as Record<string, unknown>;
        if (typeof excerpt !== 'string') continue;
        snippets.push({
          ...(typeof seq === 'number' ? { seq } : {}),
          ...(typeof role === 'string' ? { role } : {}),
          excerpt,
        });
      }
    }
    hits.push({
      sessionId,
      adapterId: typeof adapterId === 'string' ? adapterId : '',
      ...(typeof title === 'string' ? { title } : {}),
      ...(typeof cwd === 'string' ? { cwd } : {}),
      ...(typeof updatedAt === 'number' ? { updatedAt } : {}),
      ...(typeof nativeId === 'string' || nativeId === null ? { nativeId: nativeId as string | null } : {}),
      ...(typeof score === 'number' ? { score } : {}),
      snippets,
    });
  }
  return hits;
}

export function createSessionMentionProviderLogic(
  search: SessionSearchFetcher,
  opts?: {
    readonly onSelect?: ((hit: SessionSearchHit) => void) | undefined;
    /** Currently focused session, pinned first so it can be mentioned directly. */
    readonly activeSession?: SessionSearchHit | undefined;
  },
): CompletionProviderLogic<SessionSearchHit> {
  return {
    id: 'sessions',
    label: 'Sessions',
    ariaLabel: 'Session mentions',
    shortcutHint: '↑↓ · Enter',
    maxHeightClass: 'max-h-64',
    debounceMs: 150,
    keyOf: (hit) => hit.sessionId,
    match: (text, cursor) => findSessionMentionMatch(text, cursor),
    loadItems: async (match) => {
      const term = sessionSearchTerm(match.query);
      const active = opts?.activeSession;
      // `@session:` alone has no search term; show the active session directly
      // instead of hitting an endpoint that requires `q`.
      if (term === '') return active === undefined ? [] : [active];
      let hits: readonly SessionSearchHit[];
      try {
        hits = await search(term, { limit: 10 });
      } catch {
        hits = [];
      }
      const limited = hits.slice(0, 10);
      if (active === undefined) return limited;
      const activeIndex = limited.findIndex((hit) => hit.sessionId === active.sessionId);
      if (activeIndex === -1) return [active, ...limited].slice(0, 10);
      // Keep any search snippet on the matching hit, but pin the active
      // session to the top of the dropdown.
      return [
        limited[activeIndex] as SessionSearchHit,
        ...limited.slice(0, activeIndex),
        ...limited.slice(activeIndex + 1),
      ].slice(0, 10);
    },
    emptyMessage: (loading) => (loading ? 'Searching sessions…' : 'No matching sessions found.'),
    ...(opts?.onSelect !== undefined ? { onAccept: (hit: SessionSearchHit) => opts.onSelect?.(hit) } : {}),
    apply: (hit, match, text) =>
      replaceMentionRange(
        text,
        match.start,
        match.end,
        buildSessionPromptReference(hit)?.token ?? `@session:${hit.sessionId}`,
      ),
  };
}
