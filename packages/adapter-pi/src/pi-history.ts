/**
 * Pi's own persisted transcript, paged newest-first for `readNativeHistory`.
 */

import {
  extractTextBlocks,
  isRecord,
  normalizeToolHistoryBlock,
  num,
  pageNewestFirst,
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

/** Fold a Pi JSONL session file into Dirijen `Message[]`. Pure for unit tests. */
export function foldPiTranscript(text: string, sessionId: string): Message[] {
  const messages: Message[] = [];
  const toolBlocks = new Map<string, Extract<Block, { type: 'tool_call' }>>();

  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return;
    const entry = parseJson(raw);
    if (!isRecord(entry) || entry['type'] !== 'message' || !isRecord(entry['message'])) return;

    const msg = entry['message'];
    const role = str(msg['role']);
    const at = timestampOf(entry, msg);

    if (role === 'user') {
      const said = normalizePiUserText(
        contentText(msg['content']) ?? extractTextBlocks(msg['content']) ?? '',
      );
      if (said === undefined || said.trim() === '') return;
      messages.push({
        id: `native_${index}`,
        sessionId,
        seq: index,
        at,
        role: 'user',
        blocks: [{ type: 'text', text: said }],
      });
      return;
    }

    if (role === 'toolResult') {
      const callId = str(msg['toolCallId']);
      const block = callId ? toolBlocks.get(callId) : undefined;
      if (!block) return;
      block.status = msg['isError'] === true ? 'failed' : 'ok';
      const rawOutput = contentText(msg['content']) ?? extractContentText({ content: msg['content'] });
      const output = rawOutput === undefined ? undefined : normalizePiToolOutput(rawOutput, block.name);
      if (output !== undefined) {
        block.output = output;
        block.result = output;
      }
      const resultContent = (() => {
        const content = msg['content'];
        if (typeof content === 'string') return normalizePiToolOutput(content, block.name);
        if (!Array.isArray(content)) {
          return content === undefined ? undefined : sanitizePiValue(content);
        }
        return content.map((item) => {
          if (!isRecord(item)) return sanitizePiValue(item);
          if (item['type'] === 'text' && typeof item['text'] === 'string') {
            return { ...item, text: normalizePiToolOutput(item['text'], block.name) };
          }
          const placeholder = piMediaPlaceholder(item);
          return placeholder ?? sanitizePiValue(item);
        });
      })();
      if (block.result === undefined && resultContent !== undefined) block.result = resultContent;
      normalizeToolHistoryBlock(block, piTools);
      return;
    }

    if (role === 'bashExecution') {
      const command = normalizePiAssistantText(str(msg['command']) ?? '');
      const rawOutput = str(msg['output']) ?? '';
      const output = normalizePiToolOutput(rawOutput, 'bash');
      const exitCode = num(msg['exitCode']);
      const cancelled = msg['cancelled'] === true;
      const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
      const bashBlock: Extract<Block, { type: 'tool_call' }> = {
        type: 'tool_call',
        id: `bash_${index}`,
        name: 'bash',
        input: { command },
        kind: 'execute',
        status,
        ...(output !== '' ? { output, result: output } : {}),
      };
      normalizeToolHistoryBlock(bashBlock, piTools);
      messages.push({
        id: `native_${index}`,
        sessionId,
        seq: index,
        at,
        role: 'tool',
        blocks: [bashBlock],
      });
      return;
    }

    if (role !== 'assistant' || !Array.isArray(msg['content'])) return;
    const blocks: Block[] = [];
    for (const part of msg['content']) {
      if (!isRecord(part)) continue;
      if (part['type'] === 'text' && typeof part['text'] === 'string' && part['text'] !== '') {
        const normalized = normalizePiAssistantText(part['text']);
        if (normalized !== '') blocks.push({ type: 'text', text: normalized });
      } else if (
        part['type'] === 'thinking' &&
        typeof part['thinking'] === 'string' &&
        part['thinking'] !== ''
      ) {
        const normalized = normalizePiAssistantText(part['thinking']);
        if (normalized !== '') blocks.push({ type: 'thinking', text: normalized });
      } else if (part['type'] === 'toolCall' && typeof part['id'] === 'string') {
        const name = str(part['name']) ?? 'tool';
        const locations = toolLocationsFor(part['arguments']);
        const input = part['arguments'] === undefined ? undefined : sanitizePiValue(part['arguments']);
        const toolBlock: Extract<Block, { type: 'tool_call' }> = {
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
        blocks.push(toolBlock);
      } else {
        const placeholder = piMediaPlaceholder(part);
        if (placeholder !== undefined) blocks.push({ type: 'text', text: placeholder });
      }
    }
    const usage = usageFromPi(msg['usage']);
    if (usage) blocks.push({ type: 'usage', ...usage });
    if (blocks.length === 0) return;
    const provider = str(msg['provider']);
    const modelId = str(msg['model']);
    const model = modelId
      ? provider && !modelId.includes('/')
        ? `${provider}/${modelId}`
        : modelId
      : undefined;
    messages.push({
      id: `native_${index}`,
      sessionId,
      seq: index,
      at,
      role: 'assistant',
      blocks,
      ...(model ? { model } : {}),
    });
  });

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
  const text = await ctx.fs.readFile(path, 'utf8');
  return pageNewestFirst(foldPiTranscript(text, opts.nativeId), opts.cursor, opts.limit);
}
