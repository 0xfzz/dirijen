import type { Command, FsFileEntry, PromptReference, Session } from '@dirijen/web-sdk';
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
  /**
   * Fired when an item is accepted (click or Enter/Tab), after `apply` has
   * computed the text edit. Providers whose accept must also register side
   * state (e.g. a session chip) hook here instead of wrapping the accept path.
   */
  readonly onAccept?: (item: TItem, match: CompletionMatch) => void;
}

/** The `@token` ending at `cursor`, or null when `@` is not at a word boundary. */
function mentionAt(value: string, cursor: number): CompletionMatch | null {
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

/**
 * Whether an `@query` is a session-mention trigger (`@session:...` or a bare
 * `@ses_...` id prefix) rather than a workspace-file query. File mentions must
 * never claim these: `@session:` would otherwise be sent to the file index.
 */
export function isSessionMentionQuery(query: string): boolean {
  const lowered = query.toLowerCase();
  return lowered.startsWith('session:') || lowered.startsWith('ses_');
}

/** The search term behind a session-mention query (`session:fix` -> `fix`). */
export function sessionSearchTerm(query: string): string {
  const lowered = query.toLowerCase();
  return lowered.startsWith('session:') ? query.slice('session:'.length) : query;
}

export function findMentionMatch(value: string, cursor: number): CompletionMatch | null {
  const match = mentionAt(value, cursor);
  if (match === null || isSessionMentionQuery(match.query)) return null;
  return match;
}

/** Match for `@session:<term>` and `@ses_<id-prefix>` triggers only. */
export function findSessionMentionMatch(value: string, cursor: number): CompletionMatch | null {
  const match = mentionAt(value, cursor);
  if (match === null || !isSessionMentionQuery(match.query)) return null;
  return match;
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

/** `@session:<label>` with the label collapsed to one whitespace-free token. */
export function sessionMentionToken(label: string): string {
  const collapsed = label
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._~/-]/g, '');
  return `@session:${collapsed === '' ? 'session' : collapsed}`;
}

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
  if (reference.kind !== 'session' && typeof candidate.sessionId !== 'string') return null;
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
    apply: (hit, match, text) => {
      const before = text.slice(0, match.start);
      const after = text.slice(match.end);
      const token = buildSessionPromptReference(hit)?.token ?? `@session:${hit.sessionId}`;
      const insertion = after === '' || !/^\s/.test(after) ? `${token} ` : token;
      return {
        text: `${before}${insertion}${after}`,
        caret: before.length + insertion.length,
      };
    },
  };
}

// --- Session tokens in rendered prose ---------------------------------------

export interface SessionMentionToken {
  /** Index of the `@`. */
  readonly start: number;
  /** Index one past the last token character. */
  readonly end: number;
  readonly raw: string;
  /** Label after `@session:` (or the bare `@ses_…` text). */
  readonly label: string;
  /** Session id when the label itself is an id (e.g. `@session:ses_42`), else null. */
  readonly sessionId: string | null;
}

const SESSION_MENTION_RE =
  /(^|[\s([{'"`,])@session:([A-Za-z0-9._~/-]+)|(^|[\s([{'"`,])@(ses_[A-Za-z0-9_-]+)/g;

/** The session id a token label denotes, when it is id-shaped (`ses_…`). */
export function sessionMentionSessionId(label: string): string | null {
  return /^ses_[A-Za-z0-9_-]+$/.test(label) ? label : null;
}

/**
 * Every `@session:` / bare `@ses_…` token in `text`, tolerant of label
 * characters (`@session:Fix-auth.ts`) and of trailing sentence punctuation.
 */
export function findSessionMentionTokens(text: string): SessionMentionToken[] {
  SESSION_MENTION_RE.lastIndex = 0;
  const tokens: SessionMentionToken[] = [];
  let match = SESSION_MENTION_RE.exec(text);
  while (match !== null) {
    // A sentence-final `@session:ses_42.` keeps its period out of the token.
    const label = (match[2] ?? match[4] ?? '').replace(/\.+$/, '');
    const prefix = match[2] !== undefined ? (match[1] ?? '') : (match[3] ?? '');
    const start = match.index + prefix.length;
    if (label !== '') {
      const tokenLength = 1 + (match[2] !== undefined ? 'session:'.length : 0) + label.length;
      tokens.push({
        start,
        end: start + tokenLength,
        raw: text.slice(start, start + tokenLength),
        label,
        sessionId: sessionMentionSessionId(label),
      });
    }
    match = SESSION_MENTION_RE.exec(text);
  }
  return tokens;
}
