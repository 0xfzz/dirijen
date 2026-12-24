/**
 * Claude Code's own sessions, read from the store it keeps on disk, so a client can
 * import one and continue it.
 *
 * Layout (verified on claude 2.1.332): `~/.claude/projects/<encoded cwd>/<id>.jsonl`,
 * where the encoded cwd replaces every non-alphanumeric character with `-`. A
 * session's title is its first prompt (`type:"last-prompt"`, field `lastPrompt`),
 * else its first user text block, else its `summary` line on older builds.
 */

import { join } from 'node:path';
import { resolveConfigDir } from '@dirijen/exec';
import { type FileHandle, open, readdir, stat } from '@dirijen/platform/fs';
import type { NativeSessionInfo } from '@dirijen/protocol/adapter';

/** How much of a transcript is read to find its title. Titles are near the top. */
const TITLE_SCAN_BYTES = 64 * 1024;

import {
  describeHead,
  encodeProjectDir,
  nativeIdFromTranscriptFile,
  sessionCwdScope,
  titleOf,
} from './claude-sessions-pure.ts';

export { describeHead, encodeProjectDir, titleOf };

/** Read at most `maxBytes` from the start of a transcript file without loading the full file. */
export async function readHead(path: string, maxBytes = TITLE_SCAN_BYTES): Promise<string> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return buf.toString('utf8', 0, bytesRead);
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function listClaudeSessions(opts: {
  cwd?: string;
  env?: Record<string, string>;
}): Promise<NativeSessionInfo[]> {
  const configDir = resolveConfigDir({
    ...(opts.env === undefined ? {} : { env: opts.env }),
    envVar: 'CLAUDE_CONFIG_DIR',
    defaultSubpath: '.claude',
  });
  const root = join(configDir, 'projects');
  const dirs = opts.cwd ? [encodeProjectDir(opts.cwd)] : await readdir(root).catch(() => [] as string[]);

  const found: NativeSessionInfo[] = [];
  for (const dir of dirs) {
    const projectDir = join(root, dir);
    const files = await readdir(projectDir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const nativeId = nativeIdFromTranscriptFile(file);
      // A transcript literally named ".jsonl" has no native id; listing it would
      // create an unimportable empty-id session entry.
      if (!nativeId) continue;
      const path = join(projectDir, file);
      const info = await stat(path).catch(() => undefined);
      if (!info) continue;
      const head = await readHead(path, TITLE_SCAN_BYTES);
      const described = describeHead(head);
      // An explicitly scoped listing is asking about THAT directory, so the scope
      // wins. Unscoped, each session reports the directory it actually ran in —
      // without it, importing one would adopt it under whatever directory the user
      // happened to open the dialog from, and the resumed conversation would then
      // run somewhere it never ran.
      const sessionCwd = sessionCwdScope(opts.cwd, described.cwd);
      found.push({
        nativeId,
        updatedAt: info.mtimeMs,
        ...(described.title === undefined ? {} : { title: described.title }),
        ...(sessionCwd === undefined ? {} : { cwd: sessionCwd }),
      });
    }
  }
  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
