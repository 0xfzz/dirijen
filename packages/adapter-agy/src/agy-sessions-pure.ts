/**
 * Pure agy session-table and workspace normalization.
 *
 * Kept free of `node:path` and `@dirijen/platform`/`@dirijen/harness-kit` imports so
 * the rules can be exercised directly by `formal/sessions.tla.ts`; `agy-sessions.ts`
 * re-exports and delegates here (behavior unchanged).
 */
import type { NativeSessionInfo } from '@dirijen/protocol/adapter';

/** Two or more spaces separate columns, which keeps "42.3 MB" as one cell. */
const COLUMN_GAP = /\s{2,}/;

/** The first column is a conversation id, and those are uuids. */
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `agy conversations list` table -> the sessions it describes. */
export function conversationsFromTable(stdout: string): NativeSessionInfo[] {
  const found: NativeSessionInfo[] = [];
  for (const raw of stdout.split('\n')) {
    const cells = raw.trim().split(COLUMN_GAP);
    // The summary line splits into one cell and the header row's first cell is the
    // word "ID", so the uuid test is what separates rows from chrome.
    if (cells.length < 5) continue;
    const id = cells[0] ?? '';
    if (!CONVERSATION_ID.test(id)) continue;
    const modified = cells[2] ?? '';
    const at = Date.parse(modified.replace(' ', 'T'));
    // A title is free text and may itself contain a wide gap, so whatever the split
    // took off it is rejoined instead of being truncated to the first fragment.
    const title = cells.slice(4).join('  ').trim();
    found.push({
      nativeId: id,
      ...(title === '' ? {} : { title }),
      ...(Number.isNaN(at) ? {} : { updatedAt: at }),
    });
  }
  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

/**
 * A `WorkspaceURIs` entry -> a directory path.
 *
 * agy stores these as `file://` URIs, percent-encoded when the path needs it
 * (`.../Sample%20API%20Collection`), so both steps are required. Anything that is
 * not a local file — a remote or cloud workspace — has no directory we could resume
 * in and yields `undefined` rather than a plausible-looking wrong path.
 */
export function workspacePath(uri: string): string | undefined {
  const raw = uri.trim();
  if (raw === '') return undefined;
  const decoded = (value: string): string => {
    try {
      return decodeURIComponent(value);
    } catch {
      // A stray '%' is not fatal: the raw path is closer to the truth than nothing.
      return value;
    }
  };
  if (raw.startsWith('file://')) {
    const path = decoded(raw.slice('file://'.length));
    return path.startsWith('/') ? path : undefined;
  }
  return raw.startsWith('/') ? raw : undefined;
}

/**
 * The first usable workspace in a `WorkspaceURIs` value.
 *
 * agy writes this as a JSON-encoded array in its database and as a real array in its
 * JSON cache, so both shapes are accepted. A conversation with several workspaces
 * (5 of 407 here, from `--add-dir`) reports the FIRST: that is the directory the
 * conversation was opened in, and the session it is continued from.
 */
export function firstWorkspace(value: unknown): string | undefined {
  let list: unknown = value;
  if (typeof value === 'string') {
    if (value.trim() === '') return undefined;
    try {
      list = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(list)) return undefined;
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const path = workspacePath(entry);
    if (path !== undefined) return path;
  }
  return undefined;
}

/** agy's JSON cache (`cache/conversation_metadata.json`) -> conversation id -> directory. */
export function workspacesFromMetadata(raw: unknown): Map<string, string> {
  const found = new Map<string, string>();
  if (typeof raw !== 'object' || raw === null) return found;
  const conversations = (raw as { conversations?: unknown }).conversations;
  if (typeof conversations !== 'object' || conversations === null) return found;
  for (const [id, entry] of Object.entries(conversations as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const summary = (entry as { summary?: unknown }).summary;
    if (typeof summary !== 'object' || summary === null) continue;
    const path = firstWorkspace((summary as { WorkspaceURIs?: unknown }).WorkspaceURIs);
    if (path !== undefined) found.set(id, path);
  }
  return found;
}

/**
 * The subset of the catalogue inside `cwd`.
 *
 * A conversation with no known directory is KEPT. That way a failed enrichment
 * degrades to the previous unscoped listing instead of returning nothing — and an
 * empty list is indistinguishable from "this harness has no sessions", the one
 * answer that is definitely wrong.
 */
export function scopeByDirectory(
  sessions: NativeSessionInfo[],
  cwd: string | undefined,
): NativeSessionInfo[] {
  if (cwd === undefined) return sessions;
  return sessions.filter((session) => session.cwd === undefined || session.cwd === cwd);
}
