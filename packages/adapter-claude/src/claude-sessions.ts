/**
 * Claude Code's own sessions, read from the store it keeps on disk, so a client can
 * import one and continue it.
 *
 * Layout (verified on claude 2.1.332): `~/.claude/projects/<encoded cwd>/<id>.jsonl`,
 * where the encoded cwd replaces every non-alphanumeric character with `-`. A
 * session's title is its last `summary` line, else its first user message.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { NativeSessionInfo } from '@dirijen/core/adapter';

/** How much of a transcript is read to find its title. Titles are near the top. */
const TITLE_SCAN_BYTES = 64 * 1024;

export const encodeProjectDir = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function titleOf(text: string): string | undefined {
  let summary: string | undefined;
  let firstUser: string | undefined;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (line.type === 'summary' && typeof line.summary === 'string') summary = line.summary;
    if (firstUser === undefined && line.type === 'user') {
      const message = line.message as { content?: unknown } | undefined;
      if (typeof message?.content === 'string') firstUser = message.content;
    }
  }
  const title = (summary ?? firstUser ?? '').trim();
  if (!title) return undefined;
  return title.length > 80 ? `${title.slice(0, 77)}...` : title;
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
      const title = titleOf(head);
      found.push({
        nativeId: file.slice(0, -'.jsonl'.length),
        updatedAt: info.mtimeMs,
        ...(title === undefined ? {} : { title }),
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      });
    }
  }
  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
