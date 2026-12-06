/**
 * agy's saved conversations, as its own CLI reports them, so a client can import
 * one and continue it — and in the directory it actually ran in.
 *
 * `agy conversations list --limit 0 --sort age` prints a summary line, a blank
 * line, a header row, then rows whose columns are separated by two or more spaces:
 * ID / SIZE / MODIFIED / STATUS / TITLE. There is no JSON flag in the version
 * verified here (`agy 1.5.19` — `conversations list` offers only `--limit` and
 * `--sort`), so the table is what gets read.
 *
 * THE TABLE HAS NO DIRECTORY COLUMN, and that is not cosmetic. A `NativeSessionInfo`
 * without a `cwd` cannot be imported into the right place: the client falls back to
 * the directory the dialog was opened from, so resuming would run the conversation
 * somewhere it never ran. agy's own store does record it, so the listing is enriched
 * from there (see {@link workspaceDirs}) rather than left unscoped.
 *
 * Two limits remain, stated rather than papered over:
 *
 *   1. MODIFIED is local wall-clock time to the minute ("2026-11-28 00:23"), so
 *      `updatedAt` is minute-accurate. `Date.parse` reads a timezone-less
 *      date-time as local time, which is the clock the CLI printed.
 *   2. Enrichment is a second store read. If BOTH sources are unreadable, entries
 *      carry no `cwd` and the catalogue is left unscoped — the honest degradation,
 *      since a scope we cannot apply would otherwise filter to nothing and look
 *      exactly like "this harness has no sessions".
 */
import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type CoreCtx, createCtx, type NativeSessionInfo } from '@dirijen/core/adapter';

/** Two or more spaces separate columns, which keeps "42.3 MB" as one cell. */
const COLUMN_GAP = /\s{2,}/;

/** `agy conversations list` can take a while on a large store; stop it past this. */
const LIST_TIMEOUT_MS = 30_000;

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

/** Every agy store under `~/.gemini`, rather than one guessed directory name. */
function stores(root: string, ...segments: string[]): string[] {
  const found: string[] = [];
  // A machine that has never run agy has no store at all. That is a missing
  // enrichment, not a failed listing, so it must not throw.
  let entries: Dirent<string>[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(root, entry.name, ...segments);
    if (existsSync(path)) found.push(path);
  }
  return found;
}

/** The subset of `node:sqlite` used here, so the experimental types stay contained. */
type SqliteDatabase = { prepare(sql: string): { all(): unknown[] }; close(): void };

/**
 * The conversations' directories, from agy's own index.
 *
 * `conversation_summaries.db` carries `workspace_uris` per conversation and covered
 * 366 of the 366 conversations the CLI listed on this machine — the JSON cache
 * covered 324 — so it is read first.
 *
 * `node:sqlite` is experimental, so it is imported LAZILY inside a try/catch. A
 * static import would fail the whole module on a runtime without it (before Node
 * 22.5), taking the listing down instead of just this enrichment.
 */
async function workspacesFromSummaries(root: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const databases = stores(root, 'conversation_summaries.db');
  if (databases.length === 0) return found;

  let open: (new (path: string, opts?: { readOnly?: boolean }) => SqliteDatabase) | undefined;
  try {
    const mod = (await import('node:sqlite')) as unknown as {
      DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => SqliteDatabase;
    };
    open = mod.DatabaseSync;
  } catch {
    return found;
  }

  for (const path of databases) {
    let db: SqliteDatabase | undefined;
    try {
      db = new open(path, { readOnly: true });
      const rows = db.prepare('select conversation_id, workspace_uris from conversation_summaries').all();
      for (const raw of rows) {
        if (typeof raw !== 'object' || raw === null) continue;
        const row = raw as Record<string, unknown>;
        const id = typeof row.conversation_id === 'string' ? row.conversation_id : '';
        if (id === '' || found.has(id)) continue;
        const workspace = firstWorkspace(row.workspace_uris);
        if (workspace !== undefined) found.set(id, workspace);
      }
    } catch {
      // A locked, half-written or unrecognized database is one skipped source, not a
      // failed listing: the CLI's own table is what the caller actually asked for.
    } finally {
      try {
        db?.close();
      } catch {
        // Closing a read-only handle we already read from cannot fail meaningfully.
      }
    }
  }
  return found;
}

/** The same mapping from agy's JSON cache, for a runtime without `node:sqlite`. */
function workspacesFromCaches(root: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const path of stores(root, 'cache', 'conversation_metadata.json')) {
    try {
      for (const [id, workspace] of workspacesFromMetadata(JSON.parse(readFileSync(path, 'utf8')))) {
        if (!found.has(id)) found.set(id, workspace);
      }
    } catch {
      // A cache that is absent, truncated or mid-rewrite simply adds nothing.
    }
  }
  return found;
}

/** conversation id -> the directory it ran in, from whichever agy stores answer. */
export async function workspaceDirs(root: string): Promise<Map<string, string>> {
  const merged = await workspacesFromSummaries(root);
  // Both answer on a normal machine; the database wins where they disagree because
  // it covers strictly more conversations. They are merged only for the entries the
  // database could not speak for.
  for (const [id, workspace] of workspacesFromCaches(root)) {
    if (!merged.has(id)) merged.set(id, workspace);
  }
  return merged;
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

/**
 * `agy conversations list` -> its stdout, or `undefined` when the CLI failed.
 *
 * Spawned through `ctx.spawn`, so the whole process group is stopped on timeout and
 * the host event loop is never blocked: the previous `spawnSync` stalled every other
 * session for up to 30 s, and its `timeout` reached only the leader.
 */
async function readConversationTable(
  ctx: CoreCtx,
  env?: Record<string, string>,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const child = ctx.spawn('agy', ['conversations', 'list', '--limit', '0', '--sort', 'age'], {
    env,
    ...(signal ? { signal } : {}),
  });
  // Stays armed through the exit await: a process that closes stdout but lingers
  // must still be stopped rather than waited on forever.
  const timer = setTimeout(() => {
    void child.stop();
  }, LIST_TIMEOUT_MS);
  timer.unref();
  let stdout = '';
  try {
    for await (const line of ctx.lines(child.stdout)) stdout += `${line}\n`;
  } catch {
    // The CLI exited while we were reading; the exit status is the real report.
  }
  const status = await child.exited;
  clearTimeout(timer);
  // SIGTERM the group even after the leader exited: whatever it spawned shares it.
  await child.stop();
  return status === 0 ? stdout : undefined;
}

/**
 * The conversations agy has saved, each with the directory it ran in.
 *
 * `--limit 0` means "all": the default is 20, which would hide most of the history
 * this exists to surface. `--sort age` asks for newest first, though the order is
 * re-established here anyway so it does not depend on the CLI's flag.
 */
export async function listAgyConversations(opts: {
  cwd?: string;
  env?: Record<string, string>;
  /** The runtime to spawn with. Defaults to a quiet context; the process group is its own. */
  ctx?: CoreCtx;
  /** Cancels the listing and stops the whole process tree. */
  signal?: AbortSignal;
}): Promise<NativeSessionInfo[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const stdout = await readConversationTable(ctx, opts.env, opts.signal);
  if (stdout === undefined) return [];

  const home = opts.env?.HOME ?? process.env.HOME ?? homedir();
  const dirs = await workspaceDirs(join(home, '.gemini'));
  const enriched = conversationsFromTable(stdout).map((session) => {
    const cwd = dirs.get(session.nativeId);
    return cwd === undefined ? session : { ...session, cwd };
  });

  return scopeByDirectory(enriched, opts.cwd);
}
