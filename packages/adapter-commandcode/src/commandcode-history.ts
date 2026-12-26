/**
 * Command Code's persisted v3 transcript, folded into Dirijen `Message[]`.
 *
 * The file is a session header plus a tree of entries linked by `parentId`.
 * The active branch is the parent chain ending at the last entry; metadata
 * entries are skipped. Message entries use Command Code's internal V2 content
 * parts (`text`, `reasoning`, `tool-call`, `tool-result`, `image`), so tool
 * results attach to their matching tool-call block rather than becoming a
 * separate message.
 */
import {
  extractTextBlocks,
  isRecord,
  normalizeToolHistoryBlock,
  obj,
  pageNewestFirst,
  str,
} from '@dirijen/harness-kit';
import { normalizeTranscriptUserText, sanitizeTranscriptMedia } from '@dirijen/harness-kit/normalize';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type Block,
  type Message,
  type NativeHistoryPage,
  type NativeHistoryRequest,
  parseJson,
} from '@dirijen/protocol/adapter';
import {
  isInternalCommandCodeTool,
  normalizeCommandCodeAssistantText,
  normalizeCommandCodeToolOutput,
} from './commandcode-normalize.ts';
import { findCommandCodeSessionFile, parseCommandCodeSessionHeader } from './commandcode-sessions.ts';
import { commandCodeTools } from './commandcode-tools.ts';
import { stripTrailingCr } from './commandcode-transcript.ts';

type ToolBlock = Extract<Block, { type: 'tool_call' }>;

interface EntryRecord {
  lineIndex: number;
  record: Record<string, unknown>;
}

function parseRecord(text: string): Record<string, unknown> | undefined {
  return obj(parseJson(text));
}

function timestampMs(record: Record<string, unknown>): number {
  const timestamp = record['timestamp'];
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) return timestamp;
  if (typeof timestamp === 'string') {
    const parsed = Date.parse(timestamp);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function outputText(output: unknown, toolName?: string): string | undefined {
  if (typeof output === 'string' && output !== '') {
    return normalizeCommandCodeToolOutput(output, toolName);
  }
  const record = isRecord(output) ? output : undefined;
  if (!record) return undefined;
  for (const key of ['value', 'text', 'output', 'message', 'content']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') {
      return normalizeCommandCodeToolOutput(value, toolName);
    }
  }
  const blocks = extractTextBlocks(output);
  return blocks && blocks !== '' ? normalizeCommandCodeToolOutput(blocks, toolName) : undefined;
}

function toolOutputFailed(output: unknown, part: Record<string, unknown>): boolean {
  if (part['isError'] === true) return true;
  if (isRecord(output) && output['type'] === 'error-text') return true;
  if (isRecord(output) && output['isError'] === true) return true;
  return false;
}

function attachToolResult(part: Record<string, unknown>, toolBlocks: Map<string, ToolBlock>): void {
  const toolCallId = str(part['toolCallId']) ?? str(part['tool_use_id']) ?? str(part['id']);
  if (!toolCallId) return;
  const block = toolBlocks.get(toolCallId);
  if (!block) return;
  const output = part['output'] ?? part['content'] ?? part['result'];
  block.status = toolOutputFailed(output, part) ? 'failed' : 'ok';
  const text = outputText(output, block.name);
  if (text !== undefined) {
    block.output = text;
    block.result = text;
  } else if (output !== undefined) {
    block.result = sanitizeTranscriptMedia(output);
  }
  normalizeToolHistoryBlock(block, commandCodeTools);
}

function activeEntries(entries: EntryRecord[]): EntryRecord[] {
  if (entries.length === 0) return entries;
  const byId = new Map<string, EntryRecord>();
  for (const entry of entries) {
    const id = str(entry.record['id']);
    if (id) byId.set(id, entry);
  }
  const hasParentLinks = entries.some(
    (entry) => entry.record['parentId'] !== undefined && entry.record['parentId'] !== null,
  );
  if (!hasParentLinks) return entries.filter((entry) => entry.record['type'] === 'message');

  const chain: EntryRecord[] = [];
  const seen = new Set<string>();
  let current: EntryRecord | undefined = entries[entries.length - 1];
  while (current) {
    const id = str(current.record['id']);
    if (!id || seen.has(id)) break;
    seen.add(id);
    chain.push(current);
    const parentId = str(current.record['parentId']);
    if (!parentId) break;
    current = byId.get(parentId);
  }
  chain.reverse();
  if (chain.some((entry) => entry.record['type'] === 'message')) return chain;
  return entries.filter((entry) => entry.record['type'] === 'message');
}

function contentParts(content: unknown): unknown[] {
  if (Array.isArray(content)) return content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return [];
}

function foldCommandCodeEntries(entries: EntryRecord[], sessionId: string): Message[] {
  const messages: Message[] = [];
  const toolBlocks = new Map<string, ToolBlock>();

  for (const entry of activeEntries(entries)) {
    if (entry.record['type'] !== 'message') continue;
    const message = entry.record['message'];
    if (!isRecord(message)) continue;
    const role = str(message['role']);
    if (!role) continue;
    const at = timestampMs(entry.record);
    const entryIndex = entry.lineIndex;

    if (role === 'user') {
      const blocks: Block[] = [];
      for (const part of contentParts(message['content'])) {
        if (typeof part === 'string') {
          const normalized = normalizeTranscriptUserText(part);
          if (normalized !== undefined) blocks.push({ type: 'text', text: normalized });
          continue;
        }
        if (!isRecord(part)) continue;
        if (part['type'] === 'text') {
          const said = str(part['text']);
          const normalized = said === undefined ? undefined : normalizeTranscriptUserText(said);
          if (normalized !== undefined) blocks.push({ type: 'text', text: normalized });
        } else if (part['type'] === 'image' || part['type'] === 'document' || part['type'] === 'file') {
          const placeholder = sanitizeTranscriptMedia(part);
          blocks.push({
            type: 'text',
            text:
              typeof placeholder === 'string'
                ? placeholder
                : part['type'] === 'image'
                  ? '[image]'
                  : '[document]',
          });
        } else if (part['type'] === 'tool-result') {
          attachToolResult(part, toolBlocks);
        }
      }
      if (blocks.length === 0) continue;
      messages.push({
        id: `native_${entryIndex}`,
        sessionId,
        seq: entryIndex,
        at,
        role: 'user',
        blocks,
      });
      continue;
    }

    if (role === 'tool') {
      for (const part of contentParts(message['content'])) {
        if (isRecord(part) && part['type'] === 'tool-result') attachToolResult(part, toolBlocks);
      }
      continue;
    }

    if (role !== 'assistant') continue;
    const blocks: Block[] = [];
    for (const part of contentParts(message['content'])) {
      if (typeof part === 'string') {
        const normalized = normalizeCommandCodeAssistantText(part);
        if (normalized !== '') blocks.push({ type: 'text', text: normalized });
        continue;
      }
      if (!isRecord(part)) continue;
      const partType = str(part['type']);
      if (partType === 'text') {
        const said = str(part['text']);
        if (said !== undefined) {
          const normalized = normalizeCommandCodeAssistantText(said);
          if (normalized !== '') blocks.push({ type: 'text', text: normalized });
        }
      } else if (partType === 'reasoning' || partType === 'thinking') {
        const thought = str(part['text']) ?? str(part['thinking']);
        if (thought !== undefined) {
          const normalized = normalizeCommandCodeAssistantText(thought);
          if (normalized !== '') blocks.push({ type: 'thinking', text: normalized });
        }
      } else if (partType === 'tool-call') {
        const id = str(part['toolCallId']) ?? str(part['id']);
        if (!id) continue;
        const name = str(part['toolName']) ?? str(part['name']) ?? 'tool';
        const input = sanitizeTranscriptMedia(part['input'] ?? part['arguments']);
        const toolBlock: ToolBlock = {
          type: 'tool_call',
          id,
          name,
          ...(input === undefined ? {} : { input }),
          status: 'in_progress',
          ...(isInternalCommandCodeTool(name) ? { briefHidden: true } : {}),
        };
        normalizeToolHistoryBlock(toolBlock, commandCodeTools);
        toolBlocks.set(id, toolBlock);
        blocks.push(toolBlock);
      } else if (partType === 'tool-result') {
        attachToolResult(part, toolBlocks);
      } else if (partType === 'image' || partType === 'document' || partType === 'file') {
        const placeholder = sanitizeTranscriptMedia(part);
        blocks.push({
          type: 'text',
          text:
            typeof placeholder === 'string' ? placeholder : partType === 'image' ? '[image]' : '[document]',
        });
      }
    }
    if (blocks.length === 0) continue;
    const model = str(entry.record['model']) ?? str(message['model']);
    messages.push({
      id: `native_${entryIndex}`,
      sessionId,
      seq: entryIndex,
      at,
      role: 'assistant',
      blocks,
      ...(model === undefined ? {} : { model }),
    });
  }

  return messages.sort((a, b) => a.seq - b.seq);
}

export function foldCommandCodeTranscript(text: string, sessionId: string): Message[] {
  const lines = text.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trim() !== '');
  if (headerIndex === -1) return [];
  const header = parseCommandCodeSessionHeader(lines[headerIndex] ?? '');
  if (!header) return [];

  const entries: EntryRecord[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index];
    if (!raw || raw.trim() === '') continue;
    const record = parseRecord(raw);
    if (!record) continue;
    entries.push({ lineIndex: index, record });
  }
  return foldCommandCodeEntries(entries, sessionId);
}

async function foldCommandCodeTranscriptStream(
  lines: AsyncIterable<string>,
  sessionId: string,
): Promise<Message[]> {
  let headerSeen = false;
  let lineIndex = -1;
  const entries: EntryRecord[] = [];
  for await (const raw of lines) {
    lineIndex += 1;
    const line = stripTrailingCr(raw);
    if (!headerSeen) {
      if (line.trim() === '') continue;
      if (!parseCommandCodeSessionHeader(line)) return [];
      headerSeen = true;
      continue;
    }
    if (line.trim() === '') continue;
    const record = parseRecord(line);
    if (!record) continue;
    entries.push({ lineIndex, record });
  }
  if (!headerSeen) return [];
  return foldCommandCodeEntries(entries, sessionId);
}

export async function readCommandCodeHistory(
  opts: NativeHistoryRequest & { ctx?: AdapterCtx },
): Promise<NativeHistoryPage> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const path = await findCommandCodeSessionFile(opts.nativeId, {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ctx,
  });
  if (!path) return { messages: [] };
  try {
    const messages = await foldCommandCodeTranscriptStream(ctx.fs.readLines(path), opts.nativeId);
    return pageNewestFirst(messages, opts.cursor, opts.limit);
  } catch {
    return { messages: [] };
  }
}
