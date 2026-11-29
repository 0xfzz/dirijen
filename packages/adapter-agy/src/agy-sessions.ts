/**
 * agy's saved conversations, as its own CLI reports them, so a client can import
 * one and continue it.
 *
 * `agy conversations list --limit 0 --sort age` prints a summary line, a blank
 * line, a header row, then rows whose columns are separated by two or more spaces:
 * ID / SIZE / MODIFIED / STATUS / TITLE. There is no JSON flag in the version
 * verified here (`agy 1.5.19` — `conversations list` offers only `--limit` and
 * `--sort`), so the table is what gets read.
 *
 * Two limits are stated rather than papered over:
 *
 *   1. No directory. The table has no project/cwd column at all. So `cwd` stays
 *      undefined on every entry and a directory scope cannot be honoured by
 *      filtering — returning nothing for a scope we cannot apply would look
 *      exactly like "this harness has no sessions", which is the one answer that
 *      is definitely wrong. The catalogue is therefore never scoped.
 *   2. MODIFIED is local wall-clock time to the minute ("2026-11-28 00:23"), so
 *      `updatedAt` is minute-accurate. `Date.parse` reads a timezone-less
 *      date-time as local time, which is the clock the CLI printed.
 */
import { spawnSync } from 'node:child_process';
import type { NativeSessionInfo } from '@dirijen/core/adapter';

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
 * The conversations agy has saved.
 *
 * `--limit 0` means "all": the default is 20, which would hide most of the history
 * this exists to surface. `--sort age` asks for newest first, though the order is
 * re-established here anyway so it does not depend on the CLI's flag.
 */
export async function listAgyConversations(opts: {
  cwd?: string;
  env?: Record<string, string>;
}): Promise<NativeSessionInfo[]> {
  const result = spawnSync('agy', ['conversations', 'list', '--limit', '0', '--sort', 'age'], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ...opts.env },
  });
  if (result.error !== undefined || result.status !== 0) return [];
  return conversationsFromTable(result.stdout ?? '');
}
