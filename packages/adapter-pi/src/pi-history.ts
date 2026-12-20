/**
 * Pi's own persisted transcript, paged newest-first for `readNativeHistory`.
 */

import { extractTextBlocks, isRecord, num, pageNewestFirst, str } from '@dirijen/harness-kit';
import { readFile } from '@dirijen/platform/fs';
import type { Block, Message, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/protocol/adapter';
import { extractContentText, toolKindFor, toolLocationsFor, usageFromPi } from './pi-events.ts';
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

/** Fold a Pi JSONL session file into Dirijen `Message[]`. Pure for unit tests. */
export function foldPiTranscript(text: string, sessionId: string): Message[] {
  const messages: Message[] = [];
  const toolBlocks = new Map<string, Extract<Block, { type: 'tool_call' }>>();

  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return;
    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(entry) || entry['type'] !== 'message' || !isRecord(entry['message'])) return;

    const msg = entry['message'];
    const role = str(msg['role']);
    const at = timestampOf(entry, msg);

    if (role === 'user') {
      const said = extractTextBlocks(msg['content']);
      if (!said || said.trim() === '') return;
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
      const output = extractContentText({ content: msg['content'] });
      if (output !== undefined) {
        block.output = output;
        block.result = output;
      }
      return;
    }

    if (role === 'bashExecution') {
      const command = str(msg['command']) ?? '';
      const output = str(msg['output']) ?? '';
      const exitCode = num(msg['exitCode']);
      const cancelled = msg['cancelled'] === true;
      const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
      messages.push({
        id: `native_${index}`,
        sessionId,
        seq: index,
        at,
        role: 'tool',
        blocks: [
          {
            type: 'tool_call',
            id: `bash_${index}`,
            name: 'bash',
            input: { command },
            kind: 'execute',
            status,
            ...(output !== '' ? { output, result: output } : {}),
          },
        ],
      });
      return;
    }

    if (role !== 'assistant' || !Array.isArray(msg['content'])) return;
    const blocks: Block[] = [];
    for (const part of msg['content']) {
      if (!isRecord(part)) continue;
      if (part['type'] === 'text' && typeof part['text'] === 'string' && part['text'] !== '') {
        blocks.push({ type: 'text', text: part['text'] });
      } else if (
        part['type'] === 'thinking' &&
        typeof part['thinking'] === 'string' &&
        part['thinking'] !== ''
      ) {
        blocks.push({ type: 'thinking', text: part['thinking'] });
      } else if (part['type'] === 'toolCall' && typeof part['id'] === 'string') {
        const name = str(part['name']) ?? 'tool';
        const locations = toolLocationsFor(part['arguments']);
        const toolBlock: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id: part['id'],
          name,
          ...(part['arguments'] !== undefined ? { input: part['arguments'] } : {}),
          kind: toolKindFor(name),
          ...(locations ? { locations } : {}),
          status: 'in_progress',
        };
        toolBlocks.set(part['id'], toolBlock);
        blocks.push(toolBlock);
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

export async function readPiHistory(opts: NativeHistoryRequest): Promise<NativeHistoryPage> {
  const path = await findPiSessionFile(opts.nativeId, {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
  });
  if (!path) return { messages: [] };
  const text = await readFile(path, 'utf8');
  return pageNewestFirst(foldPiTranscript(text, opts.nativeId), opts.cursor, opts.limit);
}
