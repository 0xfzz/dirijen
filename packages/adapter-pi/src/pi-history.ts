/**
 * Pi's own persisted transcript, paged newest-first for `readNativeHistory`.
 */

import {
  extractTextBlocks,
  isRecord,
  normalizeToolHistoryBlock,
  num,
  pageNewestFirst,
  releaseEvictedToolCalls,
  str,
} from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type Block,
  type Message,
  type NativeHistoryPage,
  type NativeHistoryRequest,
  parseJson,
} from '@dirijen/protocol/adapter';
import { extractContentText, piTools, toolKindFor, toolLocationsFor, usageFromPi } from './pi-events.ts';
import {
  isInternalPiTool,
  normalizePiAssistantText,
  normalizePiToolOutput,
  normalizePiUserText,
  piMediaPlaceholder,
  sanitizePiValue,
} from './pi-normalize.ts';
import { findPiSessionFile } from './pi-sessions.ts';

type ToolBlock = Extract<Block, { type: 'tool_call' }>;

function timestampOf(entry: Record<string, unknown>, message: Record<string, unknown>): number {
  const msgTs = num(message['timestamp']);
  if (msgTs !== undefined) return msgTs;
  const iso = str(entry['timestamp']);
  if (iso) {
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function contentText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'] !== '') {
      parts.push(item['text']);
      continue;
    }
    const placeholder = piMediaPlaceholder(item);
    if (placeholder !== undefined) parts.push(placeholder);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

interface PiEntryContext {
  index: number;
  sessionId: string;
  at: number;
}

function foldPiUser(message: Record<string, unknown>, context: PiEntryContext): Message | undefined {
  const said = normalizePiUserText(
    contentText(message['content']) ?? extractTextBlocks(message['content']) ?? '',
  );
  if (said === undefined || said.trim() === '') return undefined;
  return {
    id: `native_${context.index}`,
    sessionId: context.sessionId,
    seq: context.index,
    at: context.at,
    role: 'user',
    blocks: [{ type: 'text', text: said }],
  };
}

function piResultContent(content: unknown, toolName: string): unknown {
  if (typeof content === 'string') return normalizePiToolOutput(content, toolName);
  if (!Array.isArray(content)) return content === undefined ? undefined : sanitizePiValue(content);
  return content.map((item) => {
    if (!isRecord(item)) return sanitizePiValue(item);
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      return { ...item, text: normalizePiToolOutput(item['text'], toolName) };
    }
    return piMediaPlaceholder(item) ?? sanitizePiValue(item);
  });
}

function foldPiToolResult(message: Record<string, unknown>, toolBlocks: Map<string, ToolBlock>): void {
  const callId = str(message['toolCallId']);
  const block = callId ? toolBlocks.get(callId) : undefined;
  if (!block) return;
  block.status = message['isError'] === true ? 'failed' : 'ok';
  const rawOutput = contentText(message['content']) ?? extractContentText({ content: message['content'] });
  const output = rawOutput === undefined ? undefined : normalizePiToolOutput(rawOutput, block.name);
  if (output !== undefined) {
    block.output = output;
    block.result = output;
  }
  const resultContent = piResultContent(message['content'], block.name);
  if (block.result === undefined && resultContent !== undefined) block.result = resultContent;
  normalizeToolHistoryBlock(block, piTools);
}

function foldPiBashExecution(message: Record<string, unknown>, context: PiEntryContext): Message {
  const command = normalizePiAssistantText(str(message['command']) ?? '');
  const output = normalizePiToolOutput(str(message['output']) ?? '', 'bash');
  const exitCode = num(message['exitCode']);
  const cancelled = message['cancelled'] === true;
  const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
  const bashBlock: ToolBlock = {
    type: 'tool_call',
    id: `bash_${context.index}`,
    name: 'bash',
    input: { command },
    kind: 'execute',
    status,
    ...(output !== '' ? { output, result: output } : {}),
  };
  normalizeToolHistoryBlock(bashBlock, piTools);
  return {
    id: `native_${context.index}`,
    sessionId: context.sessionId,
    seq: context.index,
    at: context.at,
    role: 'tool',
    blocks: [bashBlock],
  };
}

function foldPiAssistantText(part: Record<string, unknown>): Block | undefined {
  const raw =
    part['type'] === 'text' && typeof part['text'] === 'string' && part['text'] !== ''
      ? { text: part['text'], type: 'text' as const }
      : part['type'] === 'thinking' && typeof part['thinking'] === 'string' && part['thinking'] !== ''
        ? { text: part['thinking'], type: 'thinking' as const }
        : undefined;
  if (!raw) return undefined;
  const normalized = normalizePiAssistantText(raw.text);
  return normalized === '' ? undefined : { type: raw.type, text: normalized };
}

function foldPiAssistantToolCall(
  part: Record<string, unknown>,
  toolBlocks: Map<string, ToolBlock>,
): ToolBlock | undefined {
  if (part['type'] !== 'toolCall' || typeof part['id'] !== 'string') return undefined;
  const name = str(part['name']) ?? 'tool';
  const locations = toolLocationsFor(part['arguments']);
  const input = part['arguments'] === undefined ? undefined : sanitizePiValue(part['arguments']);
  const toolBlock: ToolBlock = {
    type: 'tool_call',
    id: part['id'],
    name,
    ...(input !== undefined ? { input } : {}),
    kind: toolKindFor(name),
    ...(locations ? { locations } : {}),
    status: 'in_progress',
    ...(isInternalPiTool(name) ? { briefHidden: true } : {}),
  };
  normalizeToolHistoryBlock(toolBlock, piTools);
  toolBlocks.set(part['id'], toolBlock);
  return toolBlock;
}

function foldPiAssistantPart(part: unknown, toolBlocks: Map<string, ToolBlock>): Block | undefined {
  if (!isRecord(part)) return undefined;
  const text = foldPiAssistantText(part);
  if (text) return text;
  if (part['type'] === 'toolCall') return foldPiAssistantToolCall(part, toolBlocks);
  const placeholder = piMediaPlaceholder(part);
  return placeholder === undefined ? undefined : { type: 'text', text: placeholder };
}

function foldPiAssistant(
  message: Record<string, unknown>,
  context: PiEntryContext,
  toolBlocks: Map<string, ToolBlock>,
): Message | undefined {
  if (!Array.isArray(message['content'])) return undefined;
  const blocks = message['content']
    .map((part) => foldPiAssistantPart(part, toolBlocks))
    .filter((block): block is Block => block !== undefined);
  const usage = usageFromPi(message['usage']);
  if (usage) blocks.push({ type: 'usage', ...usage });
  if (blocks.length === 0) return undefined;
  const provider = str(message['provider']);
  const modelId = str(message['model']);
  const model = modelId
    ? provider && !modelId.includes('/')
      ? `${provider}/${modelId}`
      : modelId
    : undefined;
  return {
    id: `native_${context.index}`,
    sessionId: context.sessionId,
    seq: context.index,
    at: context.at,
    role: 'assistant',
    blocks,
    ...(model ? { model } : {}),
  };
}

/** Fold one native entry, retaining call identity for results on later entries. */
function foldPiEntry(
  entry: Record<string, unknown>,
  index: number,
  sessionId: string,
  toolBlocks: Map<string, ToolBlock>,
): Message | undefined {
  if (entry['type'] !== 'message' || !isRecord(entry['message'])) return undefined;
  const msg = entry['message'];
  const role = str(msg['role']);
  const context: PiEntryContext = { index, sessionId, at: timestampOf(entry, msg) };
  if (role === 'user') return foldPiUser(msg, context);
  if (role === 'toolResult') {
    foldPiToolResult(msg, toolBlocks);
    return undefined;
  }
  if (role === 'bashExecution') return foldPiBashExecution(msg, context);
  if (role !== 'assistant') return undefined;
  return foldPiAssistant(msg, context, toolBlocks);
}

/** Fold a Pi JSONL session file into Dirijen `Message[]`. Pure for unit tests. */
export function foldPiTranscript(text: string, sessionId: string): Message[] {
  const messages: Message[] = [];
  const toolBlocks = new Map<string, ToolBlock>();
  for (const [index, raw] of text.split('\n').entries()) {
    if (raw.trim() === '') continue;
    const entry = parseJson(raw);
    if (!isRecord(entry)) continue;
    const message = foldPiEntry(entry, index, sessionId, toolBlocks);
    if (message) messages.push(message);
  }
  return messages;
}

export async function readPiHistory(
  opts: NativeHistoryRequest & { ctx?: AdapterCtx },
): Promise<NativeHistoryPage> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const path = await findPiSessionFile(opts.nativeId, {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ctx,
  });
  if (!path) return { messages: [] };

  const window = pageNewestFirst(opts.cursor, opts.limit);
  const toolBlocks = new Map<string, ToolBlock>();
  let index = 0;
  for await (const raw of ctx.fs.readLines(path)) {
    const entry = raw.trim() === '' ? undefined : parseJson(raw);
    if (isRecord(entry)) {
      const message = foldPiEntry(entry, index, opts.nativeId, toolBlocks);
      if (message) releaseEvictedToolCalls(window.add(message).released, toolBlocks);
    }
    index += 1;
  }
  return window.page();
}
