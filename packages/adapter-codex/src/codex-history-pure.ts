/**
 * Pure Codex thread -> message normalization.
 *
 * Kept free of `@dirijen/exec` imports so the rules can be exercised directly by
 * `formal/history.tla.ts`; `codex-history.ts` re-exports and delegates here.
 */
import type { Block, Message } from '@dirijen/protocol/adapter';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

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

function userTextFromItem(item: Record<string, unknown>): string {
  const content = item['content'];
  if (!Array.isArray(content)) return str(item['text']) ?? '';
  return content
    .map((part) => {
      const record = obj(part);
      if (!record) return '';
      if (record['type'] === 'text' || record['type'] === 'input_text') return str(record['text']) ?? '';
      return '';
    })
    .filter(Boolean)
    .join('\n');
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
    const text = str(item['text']);
    return text ? [{ type: 'text', text }] : [];
  }
  if (type === 'reasoning') {
    const text = stringArrayText(item['summary']) || stringArrayText(item['content']);
    return text ? [{ type: 'thinking', text }] : [];
  }
  if (type === 'commandExecution') {
    const command = commandString(item['command']);
    const exitCode = num(item['exitCode']);
    const output = str(item['aggregatedOutput']);
    const failed = item['status'] === 'failed' || (exitCode !== undefined && exitCode !== 0);
    return [
      {
        type: 'tool_call',
        id,
        name: 'shell',
        input: { command },
        ...(command ? { title: command } : {}),
        status: toolStatus(item['status'], failed),
        ...(output !== undefined ? { output } : {}),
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
        ? rawOutput
        : rawOutput !== undefined
          ? JSON.stringify(rawOutput)
          : undefined;
    return [
      {
        type: 'tool_call',
        id,
        name,
        ...(item['arguments'] !== undefined ? { input: item['arguments'] } : {}),
        status: toolStatus(item['status'], failed),
        ...(output !== undefined ? { output } : {}),
      },
    ];
  }
  if (type === 'webSearch') {
    const query = str(item['query']);
    return [
      {
        type: 'tool_call',
        id,
        name: 'web_search',
        ...(query !== undefined ? { input: { query } } : {}),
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
        const text = userTextFromItem(item).trim();
        if (text !== '') {
          out.push({
            id: `native_${seq}`,
            sessionId,
            seq,
            at,
            role: 'user',
            blocks: [{ type: 'text', text }],
          });
          seq += 1;
        }
        continue;
      }
      assistantBlocks.push(...assistantBlocksFromItem(item));
    }

    const turnErr = obj(turn['error']);
    const errMsg = str(turnErr?.['message']);
    if (errMsg) {
      assistantBlocks.push({ type: 'error', message: errMsg });
    }
    flushAssistant();
  }
  return out;
}
