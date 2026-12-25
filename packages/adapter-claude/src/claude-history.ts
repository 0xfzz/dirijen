/**
 * Claude Code's own record of a conversation, paged newest-first.
 *
 * Layout (verified on claude 2.1.x): `~/.claude/projects/<encoded cwd>/<id>.jsonl`,
 * one JSON object per line. Each `assistant` line carries ONE content block of a
 * model message (several lines share `message.id`), and each tool result arrives as a
 * later `user` line. The thread a person reads is therefore a fold over the lines:
 * assistant lines with one `message.id` merge into one message, and a `tool_result`
 * lands on the `tool_call` block that asked for it instead of becoming its own message.
 *
 * The folder name encodes the cwd lossily (`-home-me-work` is `/home/me/work` or
 * `/home/me-work`), so the file is FOUND by its id across the project folders rather
 * than derived from the cwd.
 *
 * The cursor is the index of the oldest message already served. Messages are numbered
 * from the start of the file and the file only ever appends, so an index stays true
 * while a live session keeps writing: paging older never shifts.
 */

import { join } from 'node:path';
import { pageNewestFirst, resolveConfigDir } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/protocol/adapter';
import { isSafeClaudeArtifactId, isSafeClaudeNativeId } from './claude-history-pure.ts';
import { parseClaudeTranscript } from './claude-transcript-pure.ts';
import { claudeDescriptor } from './descriptor.ts';

export { foldTranscript } from './claude-history-pure.ts';

async function findTranscript(
  ctx: AdapterCtx,
  nativeId: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  // The id becomes a file name, so anything that could escape the folder is refused.
  if (!isSafeClaudeNativeId(nativeId)) return undefined;
  const configDir = resolveConfigDir({
    env,
    envVar: claudeDescriptor.configDir.envVar,
    defaultSubpath: claudeDescriptor.configDir.defaultSubpath,
    homeDir: ctx.homeDir(),
  });
  const root = join(configDir, 'projects');
  let folders: string[];
  try {
    folders = await ctx.fs.readdir(root);
  } catch {
    return undefined;
  }
  for (const folder of folders) {
    const path = join(root, folder, `${nativeId}.jsonl`);
    try {
      if ((await ctx.fs.stat(path)).isFile()) return path;
    } catch {
      // Not in this project folder.
    }
  }
  return undefined;
}

export const pageOf = pageNewestFirst;

async function writeArtifacts(
  ctx: AdapterCtx,
  artifactDir: string,
  parsed: ReturnType<typeof parseClaudeTranscript>,
): Promise<void> {
  if (parsed.artifacts.length === 0) return;
  await ctx.fs.mkdir(artifactDir, { recursive: true, mode: 0o700 });
  await ctx.fs.chmod(artifactDir, 0o700).catch(() => {});
  for (const artifact of parsed.artifacts) {
    if (!isSafeClaudeArtifactId(artifact.id)) continue;
    const target = join(artifactDir, artifact.id);
    const bytes = Buffer.from(artifact.data, 'base64');
    await ctx.fs.writeFile(target, bytes, { mode: 0o600 });
    await ctx.fs.chmod(target, 0o600).catch(() => {});
  }
}

export async function readClaudeHistory(
  opts: NativeHistoryRequest & { ctx?: AdapterCtx },
): Promise<NativeHistoryPage> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const env = { ...ctx.env(), ...(opts.env ?? {}) };
  const path = await findTranscript(ctx, opts.nativeId, env);
  if (!path) return { messages: [] };
  const text = await ctx.fs.readFile(path, 'utf8');
  const parsed = parseClaudeTranscript(text, opts.nativeId);
  if (opts.artifactDir !== undefined) {
    try {
      await writeArtifacts(ctx, opts.artifactDir, parsed);
    } catch {
      // Artifact extraction is best effort; text placeholders still remain.
    }
  }
  return pageOf(parsed.messages, opts.cursor, opts.limit);
}
