/**
 * Claude Code's own sessions, read from the store it keeps on disk, so a client can
 * import one and continue it.
 *
 * Layout (verified on claude 2.1.332): `~/.claude/projects/<encoded cwd>/<id>.jsonl`,
 * where the encoded cwd replaces every non-alphanumeric character with `-`. A
 * session's title is its first prompt (`type:"last-prompt"`, field `lastPrompt`),
 * else its first user text block, else its `summary` line on older builds.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { NativeSessionInfo } from '@dirijen/core/adapter';

/** How much of a transcript is read to find its title. Titles are near the top. */
const TITLE_SCAN_BYTES = 64 * 1024;

export const encodeProjectDir = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

/**
 * A user message's text: either a plain string, or the first `text` block of an
 * array. Both shapes are real and the array is the common one — measured over 40
 * transcripts, user content was a block array 2,936 times against 43 plain strings.
 * Tool results share that array, so they are skipped rather than becoming titles.
 */
function userText(content: unknown): string | undefined {
  if (typeof content === 'string') return content.trim() === '' ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record.type === 'text' && typeof record.text === 'string' && record.text.trim() !== '') {
      return record.text;
    }
  }
  return undefined;
}

/**
 * What the head of a transcript says about itself: its title, and the directory it
 * was held in.
 *
 * One pass, because both answers are on the same lines and re-reading a file to
 * ask a second question about it would double the disk traffic of a listing that
 * already touches every file the harness owns.
 */
export function describeHead(text: string): { title?: string; cwd?: string } {
  let summary: string | undefined;
  let prompt: string | undefined;
  let cwd: string | undefined;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (line.type === 'summary' && typeof line.summary === 'string') summary = line.summary;
    if (prompt === undefined && line.type === 'last-prompt' && typeof line.lastPrompt === 'string') {
      prompt = line.lastPrompt;
    }
    if (prompt === undefined && line.type === 'user') {
      const message = line.message as { content?: unknown } | undefined;
      prompt = userText(message?.content);
    }
    // The transcript records the directory it ran in (`cwd`, on 248 of one file's
    // lines), which is the only trustworthy source for it: the project DIRECTORY
    // NAME is lossy (every non-alphanumeric becomes '-'), so it cannot be decoded
    // back and must never be guessed from.
    if (cwd === undefined && typeof line.cwd === 'string' && line.cwd.trim() !== '') {
      cwd = line.cwd;
    }
  }
  const title = (summary ?? prompt ?? '').trim().replace(/\s+/g, ' ');
  const capped = title === '' ? undefined : title.length > 80 ? `${title.slice(0, 77)}...` : title;
  return { ...(capped === undefined ? {} : { title: capped }), ...(cwd === undefined ? {} : { cwd }) };
}

/**
 * The text that names a session.
 *
 * Measured on 40 real transcripts (474 sit on this machine), and BOTH sources this
 * originally read had almost stopped firing: `type:"summary"` appears zero times,
 * and user `message.content` was a block array in 2,936 cases against 43 strings.
 * The line that is actually there is `type:"last-prompt"` (1,121 times across those
 * 40 files), whose `lastPrompt` is the first thing the user asked for — the best
 * available answer to "which session was this?".
 */
export function titleOf(text: string): string | undefined {
  return describeHead(text).title;
}

export async function listClaudeSessions(opts: {
  cwd?: string;
  env?: Record<string, string>;
}): Promise<NativeSessionInfo[]> {
  const home = opts.env?.HOME ?? process.env.HOME ?? '';
  const root = join(home, '.claude', 'projects');
  const dirs = opts.cwd ? [encodeProjectDir(opts.cwd)] : await readdir(root).catch(() => [] as string[]);

  const found: NativeSessionInfo[] = [];
  for (const dir of dirs) {
    const projectDir = join(root, dir);
    const files = await readdir(projectDir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const path = join(projectDir, file);
      const info = await stat(path).catch(() => undefined);
      if (!info) continue;
      const head = (await readFile(path, 'utf8').catch(() => '')).slice(0, TITLE_SCAN_BYTES);
      const described = describeHead(head);
      // An explicitly scoped listing is asking about THAT directory, so the scope
      // wins. Unscoped, each session reports the directory it actually ran in —
      // without it, importing one would adopt it under whatever directory the user
      // happened to open the dialog from, and the resumed conversation would then
      // run somewhere it never ran.
      const sessionCwd = opts.cwd ?? described.cwd;
      found.push({
        nativeId: file.slice(0, -'.jsonl'.length),
        updatedAt: info.mtimeMs,
        ...(described.title === undefined ? {} : { title: described.title }),
        ...(sessionCwd === undefined ? {} : { cwd: sessionCwd }),
      });
    }
  }
  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
