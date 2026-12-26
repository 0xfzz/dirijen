/**
 * Pure Codex thread -> message normalization.
 *
 * Kept free of `@dirijen/exec` imports so the rules can be exercised directly by
 * `formal/history.tla.ts`; `codex-history.ts` re-exports and delegates here.
 */

import type { Block, Message } from '@dirijen/protocol/adapter';
import { isRecord } from '@dirijen/protocol/adapter';
import {
  codexMediaPlaceholder,
  isInternalCodexTool,
  normalizeCodexAssistantText,
  normalizeCodexToolOutput,
  normalizeCodexUserText,
  sanitizeCodexValue,
} from './codex-normalize.ts';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined => (isRecord(value) ? value : undefined);

function epochMillis(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const seconds = num(value);
  return seconds === undefined || seconds <= 0 ? undefined : seconds > 1e11 ? seconds : seconds * 1000;
}

function stringArrayText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw)) return '';
  return raw
    .map((part) => (typeof part === 'string' ? part : (str(obj(part)?.['text']) ?? '')))
    .filter(Boolean)
    .join('\n');
}

const PLAN_ITEM_TYPES = new Set([
  'update_plan',
  'plan',
  'todo_write',
  'todoWrite',
  'tool_search',
  'toolSearch',
  'toolsearch',
]);

function userTextFromItem(item: Record<string, unknown>): string {
  const content = item['content'];
  if (!Array.isArray(content)) return str(item['text']) ?? '';
  const parts: string[] = [];
  for (const part of content) {
    const record = obj(part);
    if (!record) continue;
    if (record['type'] === 'text' || record['type'] === 'input_text') {
      const text = str(record['text']);
      if (text !== undefined) parts.push(text);
      continue;
    }
    const placeholder = codexMediaPlaceholder(record);
    if (placeholder !== undefined) parts.push(placeholder);
  }
  return parts.join('\n');
}

function commandString(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string').join(' ');
  return '';
}

function toolStatus(raw: unknown, hasError: boolean): 'ok' | 'failed' | 'declined' {
  if (raw === 'declined' || raw === 'cancelled') return 'declined';
  if (raw === 'failed' || hasError) return 'failed';
  return 'ok';
}

function assistantBlocksFromItem(item: Record<string, unknown>): Block[] {
  const type = str(item['type']);
  const id = str(item['id']) ?? 'item';
  if (type === 'agentMessage') {
    const raw = str(item['text']);
    if (raw === undefined) return [];
    const text = normalizeCodexAssistantText(raw);
    return text !== '' ? [{ type: 'text', text }] : [];
  }
  if (type === 'reasoning') {
    const raw = stringArrayText(item['summary']) || stringArrayText(item['content']);
    if (raw === '') return [];
    const text = normalizeCodexAssistantText(raw);
    return text !== '' ? [{ type: 'thinking', text }] : [];
  }
  if (type !== undefined && PLAN_ITEM_TYPES.has(type)) {
    const name = type === 'plan' ? 'update_plan' : type;
    const rawInput = item['arguments'] ?? item['input'] ?? item['plan'] ?? item['steps'];
    const input = rawInput === undefined ? undefined : sanitizeCodexValue(rawInput);
    return [
      {
        type: 'tool_call',
        id,
        name,
        ...(input !== undefined ? { input } : {}),
        kind: 'think',
        status: 'ok',
        briefHidden: true,
      },
    ];
  }
  if (type === 'commandExecution') {
    const command = normalizeCodexAssistantText(commandString(item['command']));
    const exitCode = num(item['exitCode']);
    const rawOutput = str(item['aggregatedOutput']);
    const output = rawOutput === undefined ? undefined : normalizeCodexToolOutput(rawOutput, 'shell');
    const failed = item['status'] === 'failed' || (exitCode !== undefined && exitCode !== 0);
    return [
      {
        type: 'tool_call',
        id,
        name: 'shell',
        input: { command },
        ...(command ? { title: command } : {}),
        status: toolStatus(item['status'], failed),
        ...(output !== undefined && output !== '' ? { output } : {}),
      },
    ];
  }
  if (type === 'fileChange') {
    const changes = Array.isArray(item['changes']) ? item['changes'] : [];
    const locations = changes
      .map((change) => str(obj(change)?.['path']))
      .filter((path): path is string => path !== undefined)
      .map((path) => ({ path }));
    const failed = item['status'] === 'failed' || (item['error'] !== undefined && item['error'] !== null);
    return [
      {
        type: 'tool_call',
        id,
        name: 'apply_patch',
        ...(locations.length > 0 ? { locations } : {}),
        status: toolStatus(item['status'], failed),
      },
    ];
  }
  if (type === 'mcpToolCall' || type === 'dynamicToolCall') {
    const name =
      type === 'mcpToolCall'
        ? `${str(item['server']) ?? 'mcp'}/${str(item['tool']) ?? 'tool'}`
        : (str(item['tool']) ?? 'tool');
    const failed = (item['error'] !== undefined && item['error'] !== null) || item['success'] === false;
    const rawOutput = item['result'] ?? item['contentItems'] ?? (failed ? item['error'] : undefined);
    const output =
      typeof rawOutput === 'string'
        ? normalizeCodexToolOutput(rawOutput, name)
        : rawOutput !== undefined
          ? JSON.stringify(sanitizeCodexValue(rawOutput))
          : undefined;
    const input = item['arguments'] === undefined ? undefined : sanitizeCodexValue(item['arguments']);
    return [
      {
        type: 'tool_call',
        id,
        name,
        ...(input !== undefined ? { input } : {}),
        status: toolStatus(item['status'], failed),
        ...(output !== undefined ? { output } : {}),
        ...(isInternalCodexTool(name) ? { briefHidden: true } : {}),
      },
    ];
  }
  if (type === 'webSearch') {
    const query = str(item['query']);
    const normalizedQuery = query === undefined ? undefined : normalizeCodexAssistantText(query);
    return [
      {
        type: 'tool_call',
        id,
        name: 'web_search',
        ...(normalizedQuery !== undefined ? { input: { query: normalizedQuery } } : {}),
        status: 'ok',
      },
    ];
  }
  return [];
}

/** Pure `thread/read` (`thread`) -> normalized Dirijen `Message[]` in chronological order. */
export function messagesFromCodexThread(thread: unknown, sessionId: string): Message[] {
  const record = obj(thread);
  if (!record) return [];
  const turns = Array.isArray(record['turns']) ? record['turns'] : [];
  const out: Message[] = [];
  let seq = 0;

  for (const rawTurn of turns) {
    const turn = obj(rawTurn);
    if (!turn) continue;
    const at = epochMillis(turn['startedAt']) ?? epochMillis(turn['completedAt']) ?? 0;
    const items = Array.isArray(turn['items']) ? turn['items'] : [];
    const assistantBlocks: Block[] = [];

    const flushAssistant = (): void => {
      if (assistantBlocks.length === 0) return;
      out.push({
        id: `native_${seq}`,
        sessionId,
        seq,
        at,
        role: 'assistant',
        blocks: [...assistantBlocks],
      });
      seq += 1;
      assistantBlocks.length = 0;
    };

    for (const rawItem of items) {
      const item = obj(rawItem);
      if (!item) continue;
      if (item['type'] === 'userMessage') {
        flushAssistant();
        const text = normalizeCodexUserText(userTextFromItem(item));
        if (text !== undefined) {
          out.push({
            id: `native_${seq}`,
            sessionId,
            seq,
            at,
            role: 'user',
            blocks: [{ type: 'text', text: text.trim() }],
          });
          seq += 1;
        }
        continue;
      }
      assistantBlocks.push(...assistantBlocksFromItem(item));
    }

    const turnErr = obj(turn['error']);
    const rawErr = str(turnErr?.['message']);
    const errMsg = rawErr === undefined ? '' : normalizeCodexAssistantText(rawErr);
    if (errMsg !== '') {
      assistantBlocks.push({ type: 'error', message: errMsg });
    }
    flushAssistant();
  }
  return out;
}
