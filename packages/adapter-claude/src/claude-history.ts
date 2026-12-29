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
 * History reads stream complete request→response groups through the canonical pure
 * parser. The existing opaque cursor carries the oldest physical line already served;
 * append-only writes therefore never move a backwards page boundary.
 */

import { join } from 'node:path';
import { isRecord, pageNewestFirst, resolveConfigDir } from '@dirijen/harness-kit';
import { isPureMarkupText, normalizeTranscriptText } from '@dirijen/harness-kit/normalize';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/protocol/adapter';
import { DirijenError, parseJson } from '@dirijen/protocol/adapter';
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
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw new DirijenError('ADAPTER_FAILED', `cannot list native transcripts: ${String(error)}`);
  }
  for (const folder of folders) {
    const path = join(root, folder, `${nativeId}.jsonl`);
    try {
      if ((await ctx.fs.stat(path)).isFile()) return path;
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') continue;
      throw new DirijenError('ADAPTER_FAILED', `cannot inspect native transcript: ${String(error)}`);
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

const HIDE_EXACT = new Set(['Continue from where you left off.', 'No response requested.']);

function userTextStartsRequest(text: string): boolean {
  const stripped = normalizeTranscriptText(text).trim();
  if (stripped === '' || HIDE_EXACT.has(stripped)) return false;
  if (
    /^\s*<(?:task-notification|local-command-caveat|local-command-stdout|local-command-stderr)\b/.test(
      stripped,
    )
  ) {
    return false;
  }
  if (/^Base directory for this skill:/.test(stripped)) return false;
  return !isPureMarkupText(stripped);
}

/** Only visible user requests split parser groups; tool/task results remain on their chain. */
function startsRequestGroup(raw: string): boolean {
  const parsed: unknown = parseJson(raw);
  if (!isRecord(parsed) || parsed['type'] !== 'user') return false;
  if (parsed['isSidechain'] === true || parsed['isMeta'] === true) return false;
  if (parsed['isCompactSummary'] === true) return true;
  const message = parsed['message'];
  if (!isRecord(message)) return false;
  const content = message['content'];
  if (typeof content === 'string') return userTextStartsRequest(content);
  if (!Array.isArray(content)) return false;
  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part['type'] === 'text' && typeof part['text'] === 'string' && userTextStartsRequest(part['text'])) {
      return true;
    }
    if (part['type'] === 'image' || part['type'] === 'document') return true;
  }
  return false;
}

export async function readClaudeHistory(
  opts: NativeHistoryRequest & { ctx?: AdapterCtx },
): Promise<NativeHistoryPage> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const env = { ...ctx.env(), ...(opts.env ?? {}) };
  const path = await findTranscript(ctx, opts.nativeId, env);
  if (!path) return { messages: [] };
  const window = pageNewestFirst(opts.cursor, opts.limit);

  const appendGroup = async (lines: string[], start: number): Promise<void> => {
    if (lines.length === 0) return;
    const parsed = parseClaudeTranscript(lines.join('\n'), opts.nativeId);
    if (opts.artifactDir !== undefined) {
      try {
        await writeArtifacts(ctx, opts.artifactDir, parsed);
      } catch {
        // Artifact extraction is best effort; text placeholders still remain.
      }
    }
    for (const message of parsed.messages) {
      const seq = start + message.seq;
      const shifted = {
        ...message,
        id: message.id.replace(/^native_\d+/, `native_${seq}`),
        seq,
      };
      window.add(shifted);
    }
  };

  let start = 0;
  let group: string[] = [];
  let index = 0;
  for await (const raw of ctx.fs.readLines(path)) {
    if (group.length > 0 && startsRequestGroup(raw)) {
      await appendGroup(group, start);
      group = [];
      start = index;
    }
    group.push(raw);
    index += 1;
  }
  await appendGroup(group, start);

  return window.page();
}
