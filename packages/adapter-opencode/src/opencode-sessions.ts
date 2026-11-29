/**
 * opencode's own sessions, read from the store its CLI manages, so a client can
 * import one and continue it.
 *
 * `opencode session list` is deliberately NOT used: in the build verified here
 * (`opencode 1.18.35`) it prints nothing at all — with `--format json` or without,
 * inside a project directory or not. It bootstraps an instance, logs, and disposes.
 * A command that cannot be told apart from "no sessions" would be the worst
 * possible source here, so note it before anyone "restores" it.
 *
 * The sessions live in the harness's SQLite database, which its own tool exposes as
 * JSON:
 *
 *   opencode db "<sql>" --format json   ->   [ { column: value, ... }, ... ]
 *
 * Going through that tool keeps this independent of the database's file format and
 * needs no sqlite driver (`node:sqlite` exists on Node 22+ but is experimental and
 * warns on every run).
 *
 * Two filters belong in the query because the database is what knows about them:
 * `parent_id is null` drops subagent sessions — real rows exist with a parent, e.g.
 * "Survey mobile Flutter source (@explore subagent)" — and `time_archived is null`
 * drops archived ones. `time_updated` is already epoch MILLISECONDS.
 */
import { spawnSync } from 'node:child_process';
import type { NativeSessionInfo } from '@dirijen/core/adapter';

/** Top-level, unarchived sessions, newest first. */
export const SESSIONS_QUERY =
  'select id, title, directory, time_updated from session ' +
  'where parent_id is null and time_archived is null ' +
  'order by time_updated desc limit 200';

/**
 * Rows from {@link SESSIONS_QUERY} -> sessions. Exported so the mapping can be
 * tested against recorded JSON, with no database and no binary.
 *
 * Absent values are omitted rather than emitted as empty strings: an empty title
 * would render as a blank row, and the client falls back to the id when the title
 * is absent, which is the honest display.
 */
export function sessionsFromRows(rows: unknown, cwd?: string): NativeSessionInfo[] {
  if (!Array.isArray(rows)) return [];
  const found: NativeSessionInfo[] = [];
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null) continue;
    const row = raw as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id : '';
    if (id === '') continue;
    const directory = typeof row.directory === 'string' && row.directory !== '' ? row.directory : undefined;
    // A directory scope is only applied to rows that state one; agy's problem (a
    // harness that reports no directory at all) is not opencode's.
    if (cwd !== undefined && directory !== cwd) continue;
    const title = typeof row.title === 'string' && row.title.trim() !== '' ? row.title.trim() : undefined;
    const updatedAt = typeof row.time_updated === 'number' ? row.time_updated : undefined;
    found.push({
      nativeId: id,
      ...(title === undefined ? {} : { title }),
      ...(directory === undefined ? {} : { cwd: directory }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    });
  }
  return found;
}

/** The sessions opencode has saved. Returns `[]` rather than throwing: listing is a read. */
export async function listOpencodeSessions(opts: {
  cwd?: string;
  env?: Record<string, string>;
}): Promise<NativeSessionInfo[]> {
  const result = spawnSync('opencode', ['db', SESSIONS_QUERY, '--format', 'json'], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...opts.env },
  });
  if (result.error !== undefined || result.status !== 0) return [];
  const text = (result.stdout ?? '').trim();
  if (text === '') return [];
  try {
    return sessionsFromRows(JSON.parse(text), opts.cwd);
  } catch {
    return [];
  }
}
