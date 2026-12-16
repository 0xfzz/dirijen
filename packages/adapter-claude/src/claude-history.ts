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
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { extractTextBlocks, isRecord, num, pageNewestFirst, resolveConfigDir } from '@dirijen/exec';
import type { Block, Message, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/protocol/adapter';

type Line = Record<string, unknown>;

async function findTranscript(nativeId: string, env?: Record<string, string>): Promise<string | undefined> {
  // The id becomes a file name, so anything that could escape the folder is refused.
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const configDir = resolveConfigDir({
    ...(env === undefined ? {} : { env }),
    envVar: 'CLAUDE_CONFIG_DIR',
    defaultSubpath: '.claude',
  });
  const root = join(configDir, 'projects');
  let folders: string[];
  try {
    folders = await readdir(root);
  } catch {
    return undefined;
  }
  for (const folder of folders) {
    const path = join(root, folder, `${nativeId}.jsonl`);
    try {
      if ((await stat(path)).isFile()) return path;
    } catch {
      // Not in this project folder.
    }
  }
  return undefined;
}

/** The transcript text -> the thread a reader sees. Pure, so it is tested without a disk. */
export function foldTranscript(text: string, sessionId: string): Message[] {
  const messages: Message[] = [];
  const byModelId = new Map<string, Message>();
  const toolBlocks = new Map<string, Extract<Block, { type: 'tool_call' }>>();

  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return;
    let line: Line;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return;
      line = parsed;
    } catch {
      // A line cut off mid-write by a live session is skipped, not fatal.
      return;
    }
    // Subagent work and harness-injected context are not the conversation.
    if (line['isSidechain'] === true || line['isMeta'] === true) return;
    const message = line['message'];
    if (!isRecord(message)) return;
    const at = typeof line['timestamp'] === 'string' ? Date.parse(line['timestamp']) : Number.NaN;
    const when = Number.isNaN(at) ? 0 : at;

    if (line['type'] === 'user') {
      const content = message['content'];
      if (Array.isArray(content)) {
        for (const part of content) {
          if (!isRecord(part) || part['type'] !== 'tool_result') continue;
          const call =
            typeof part['tool_use_id'] === 'string' ? toolBlocks.get(part['tool_use_id']) : undefined;
          if (!call) continue;
          call.status = part['is_error'] === true ? 'failed' : 'ok';
          call.result = part['content'];
          const output = extractTextBlocks(part['content']);
          if (output !== undefined) call.output = output;
        }
      }
      const said = extractTextBlocks(content);
      if (!said || said.trim() === '') return;
      messages.push({
        id: `native_${index}`,
        sessionId,
        seq: index,
        at: when,
        role: 'user',
        blocks: [{ type: 'text', text: said }],
      });
      return;
    }

    if (line['type'] !== 'assistant' || !Array.isArray(message['content'])) return;
    const modelId = typeof message['id'] === 'string' ? message['id'] : `line_${index}`;
    let target = byModelId.get(modelId);
    if (!target) {
      target = { id: `native_${index}`, sessionId, seq: index, at: when, role: 'assistant', blocks: [] };
      if (typeof message['model'] === 'string') target.model = message['model'];
      byModelId.set(modelId, target);
      messages.push(target);
    }
    for (const part of message['content']) {
      if (!isRecord(part)) continue;
      if (part['type'] === 'text' && typeof part['text'] === 'string') {
        target.blocks.push({ type: 'text', text: part['text'] });
      } else if (part['type'] === 'thinking' && typeof part['thinking'] === 'string') {
        target.blocks.push({ type: 'thinking', text: part['thinking'] });
      } else if (part['type'] === 'tool_use' && typeof part['id'] === 'string') {
        const block: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id: part['id'],
          name: typeof part['name'] === 'string' ? part['name'] : 'tool',
          input: part['input'],
          status: 'in_progress',
        };
        toolBlocks.set(part['id'], block);
        target.blocks.push(block);
      }
    }
    if (isRecord(message['usage'])) {
      const u = message['usage'];
      const inputTokens = num(u['input_tokens']);
      const outputTokens = num(u['output_tokens']);
      const cacheCreationRaw = num(u['cache_creation_input_tokens']);
      const cacheCreation = cacheCreationRaw ?? 0;
      const cacheRead = num(u['cache_read_input_tokens']);
      const reasoningTokens = isRecord(u['output_tokens_details'])
        ? num(u['output_tokens_details']['thinking_tokens'])
        : undefined;
      const contextTokens =
        inputTokens !== undefined || cacheCreation > 0 || cacheRead !== undefined
          ? (inputTokens ?? 0) + cacheCreation + (cacheRead ?? 0)
          : undefined;
      if (inputTokens !== undefined || outputTokens !== undefined || contextTokens !== undefined) {
        const usageBlock: Extract<Block, { type: 'usage' }> = {
          type: 'usage',
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
          ...(cacheCreationRaw !== undefined ? { cacheWriteTokens: cacheCreationRaw } : {}),
          ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          ...(contextTokens !== undefined ? { contextTokens } : {}),
        };
        const existingIndex = target.blocks.findIndex((b) => b.type === 'usage');
        if (existingIndex >= 0) target.blocks[existingIndex] = usageBlock;
        else target.blocks.push(usageBlock);
      }
    }
  });
  return messages.filter((message) => message.blocks.length > 0);
}

export const pageOf = pageNewestFirst;

export async function readClaudeHistory(opts: NativeHistoryRequest): Promise<NativeHistoryPage> {
  const path = await findTranscript(opts.nativeId, opts.env);
  if (!path) return { messages: [] };
  const text = await readFile(path, 'utf8');
  return pageOf(foldTranscript(text, opts.nativeId), opts.cursor, opts.limit);
}
