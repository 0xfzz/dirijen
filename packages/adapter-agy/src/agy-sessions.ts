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

import { join } from 'node:path';
import { createCoreCliRunner, resolveHomeDir } from '@dirijen/harness-kit';
import {
  createCtx,
  openSqlDatabase,
  readJsonFileSync,
  type SqlDatabase,
  type SqlDriver,
} from '@dirijen/platform';
import { type Dirent, existsSync, readdirSync } from '@dirijen/platform/fs';
import type { AdapterCtx, NativeSessionInfo } from '@dirijen/protocol/adapter';
import {
  conversationsFromTable,
  firstWorkspace,
  scopeByDirectory,
  workspacePath,
  workspacesFromMetadata,
} from './agy-sessions-pure.ts';

export { conversationsFromTable, firstWorkspace, scopeByDirectory, workspacePath, workspacesFromMetadata };

/** `agy conversations list` can take a while on a large store; stop it past this. */
const LIST_TIMEOUT_MS = 30_000;

/** Every agy store under `~/.gemini`, rather than one guessed directory name. */
export function findAgyStorePaths(root: string, ...segments: string[]): string[] {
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

/**
 * The conversations' directories, from agy's own index.
 *
 * `conversation_summaries.db` carries `workspace_uris` per conversation and covered
 * 366 of the 366 conversations the CLI listed on this machine — the JSON cache
 * covered 324 — so it is read first.
 *
 * Uses the runtime-portable `SqlDriver` (`bun:sqlite`), degrading gracefully if
 * SQLite is unavailable.
 */
async function workspacesFromSummaries(root: string, sqlDriver?: SqlDriver): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const databases = findAgyStorePaths(root, 'conversation_summaries.db');
  if (databases.length === 0) return found;

  for (const path of databases) {
    let db: SqlDatabase | undefined;
    try {
      db = openSqlDatabase(path, { readonly: true }, sqlDriver);
      const rows = db.prepare('select conversation_id, workspace_uris from conversation_summaries').all();
      for (const raw of rows) {
        if (typeof raw !== 'object' || raw === null) continue;
        const row = raw as Record<string, unknown>;
        const id = typeof row['conversation_id'] === 'string' ? row['conversation_id'] : '';
        if (id === '' || found.has(id)) continue;
        const workspace = firstWorkspace(row['workspace_uris']);
        if (workspace !== undefined) found.set(id, workspace);
      }
    } catch {
      // A locked, half-written, unavailable SQLite runtime, or unrecognized database
      // is one skipped source, not a failed listing: the CLI's own table is what
      // the caller actually asked for.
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

/** The same mapping from agy's JSON cache, for when the SQLite store is unavailable. */
function workspacesFromCaches(root: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const path of findAgyStorePaths(root, 'cache', 'conversation_metadata.json')) {
    try {
      for (const [id, workspace] of workspacesFromMetadata(readJsonFileSync(path))) {
        if (!found.has(id)) found.set(id, workspace);
      }
    } catch {
      // A cache that is absent, truncated or mid-rewrite simply adds nothing.
    }
  }
  return found;
}

/** conversation id -> the directory it ran in, from whichever agy stores answer. */
export async function workspaceDirs(root: string, sqlDriver?: SqlDriver): Promise<Map<string, string>> {
  const merged = await workspacesFromSummaries(root, sqlDriver);
  // Both answer on a normal machine; the database wins where they disagree because
  // it covers strictly more conversations. They are merged only for the entries the
  // database could not speak for.
  for (const [id, workspace] of workspacesFromCaches(root)) {
    if (!merged.has(id)) merged.set(id, workspace);
  }
  return merged;
}

/**
 * `agy conversations list` -> its stdout, or `undefined` when the CLI failed.
 *
 * Routed through `createCoreCliRunner`, so the whole process group is stopped on
 * timeout/abort, stderr is drained, and the host event loop is never blocked.
 */
async function readConversationTable(
  ctx: AdapterCtx,
  binary: string,
  env?: Record<string, string>,
  signal?: AbortSignal,
  appDataDir?: string,
): Promise<string | undefined> {
  const run = createCoreCliRunner(ctx);
  try {
    const args = ['conversations', 'list', '--limit', '0', '--sort', 'age'];
    if (appDataDir) args.push('--app-data-dir', appDataDir);
    const { exitCode, stdout } = await run(binary, args, {
      ...(env === undefined ? {} : { env }),
      timeoutMs: LIST_TIMEOUT_MS,
      ...(signal === undefined ? {} : { signal }),
    });
    return exitCode === 0 ? stdout : undefined;
  } catch {
    return undefined;
  }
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
  binary?: string;
  appDataDir?: string;
  /** The runtime to spawn with. Defaults to a quiet context; the process group is its own. */
  ctx?: AdapterCtx;
  /** Cancels the listing and stops the whole process tree. */
  signal?: AbortSignal;
  /** Optional portable SQLite driver override. */
  sqlDriver?: SqlDriver;
}): Promise<NativeSessionInfo[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const appDataDir = opts.appDataDir?.trim() || undefined;
  const stdout = await readConversationTable(ctx, opts.binary ?? 'agy', opts.env, opts.signal, appDataDir);
  if (stdout === undefined) return [];

  const home = resolveHomeDir(opts.env);
  const dirs = await workspaceDirs(appDataDir ?? join(home, '.gemini'), opts.sqlDriver);
  const enriched = conversationsFromTable(stdout).map((session) => {
    const cwd = dirs.get(session.nativeId);
    return cwd === undefined ? session : { ...session, cwd };
  });

  return scopeByDirectory(enriched, opts.cwd);
}
