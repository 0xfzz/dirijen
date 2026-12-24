/**
 * Normalized native transcript parser for the wrapper's own JSONL log.
 *
 * Implements the reference view-oriented compiler's lex/merge/normalize
 * semantics in TypeScript: junk records are discarded, split assistant chunks
 * merge by message id, tool results attach to their calls, tool input/output
 * text is sanitized, compact summaries become non-searchable markers, and
 * base64 media is collected as stable artifact ids instead of inline blobs.
 */

import type { Block, Message } from '@dirijen/protocol/adapter';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function extractTextBlocks(blocks: unknown, separator = '\n'): string | undefined {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'] !== '') {
      parts.push(item['text']);
    }
  }
  return parts.length > 0 ? parts.join(separator) : undefined;
}

type Line = Record<string, unknown>;

export interface ClaudeArtifact {
  id: string;
  mediaType: string;
  data: string;
}

export interface ParsedClaudeTranscript {
  messages: Message[];
  artifacts: ClaudeArtifact[];
  compactSummary: boolean;
}

const DISCARD_TYPES = new Set(['queue-operation', 'file-history-snapshot', 'last-prompt', 'progress']);
const DISCARD_SUBTYPES = new Set([
  'stop_hook_summary',
  'api_error',
  'bridge_status',
  'informational',
  'local_command',
]);
const HIDE_EXACT = new Set(['Continue from where you left off.', 'No response requested.']);

function hash(value: string): string {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193);
  }
  return (result >>> 0).toString(16).padStart(8, '0');
}

export function sanitizeClaudeText(text: string): string {
  if (!text) return text;
  const ansi = new RegExp(`${String.fromCharCode(0x1b)}(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~])`, 'g');
  const ctrl = new RegExp(
    `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x08)}${String.fromCharCode(0x0b)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-${String.fromCharCode(0x9f)}]`,
    'g',
  );
  return text.replace(/\r/g, '').replace(ansi, '').replace(ctrl, '');
}

function stripBriefNoise(text: string): string {
  const noise = /<(ide_opened_file|ide_selection|system-reminder|command-message)>[\s\S]*?<\/\1>\s*/g;
  const commandTag = /<\/?(?:command-name|command-args)>/g;
  return text.replace(noise, '').replace(commandTag, '').trim();
}

function userShouldHide(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === '') return true;
  if (HIDE_EXACT.has(trimmed)) return true;
  if (
    /^\s*<(?:task-notification|local-command-caveat|local-command-stdout|local-command-stderr)\b/.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (/^Base directory for this skill:/.test(trimmed)) return true;
  return stripBriefNoise(trimmed) === '';
}

function rawToolText(text: string, toolName: string): string {
  let out = sanitizeClaudeText(text);
  if (toolName !== 'Read') return out;
  out = out
    .split('\n')
    .map((line) => {
      const arrow = line.indexOf('→');
      if (arrow < 0) return line;
      const head = line.slice(0, arrow);
      if (head.trim() === '' || !/^\d+$/.test(head.trim())) return line;
      return line.slice(arrow + 1);
    })
    .join('\n');
  return out;
}

function mediaExt(mediaType: string, fallback: string): string {
  const slash = mediaType.indexOf('/');
  if (slash < 0) return fallback;
  const raw = mediaType.slice(slash + 1).split('+')[0] ?? '';
  if (raw === 'jpeg') return 'jpg';
  return raw !== '' ? raw : fallback;
}

function recordArtifact(
  source: unknown,
  kind: 'image' | 'document',
  artifacts: ClaudeArtifact[],
): string | undefined {
  if (!isRecord(source)) return kind === 'image' ? '[image]' : '[document]';
  if (source['type'] !== 'base64' || typeof source['data'] !== 'string') {
    return kind === 'image' ? '[image]' : '[document]';
  }
  const mediaType =
    typeof source['media_type'] === 'string'
      ? source['media_type']
      : kind === 'image'
        ? 'image/png'
        : 'application/octet-stream';
  const ext = mediaExt(mediaType, kind === 'image' ? 'png' : 'bin');
  const id = `artifact_${hash(source['data'])}.${ext}`;
  if (!artifacts.some((item) => item.id === id)) {
    artifacts.push({ id, mediaType, data: source['data'] });
  }
  return `[${kind}: ${id}]`;
}

function toolResultText(content: unknown, toolName: string, artifacts: ClaudeArtifact[]): string {
  if (typeof content === 'string') return rawToolText(content, toolName);
  if (!Array.isArray(content))
    return extractTextBlocks(content) ? rawToolText(extractTextBlocks(content) ?? '', toolName) : '';
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string') {
      parts.push(rawToolText(item['text'], toolName));
    } else if (item['type'] === 'image') {
      parts.push(recordArtifact(item['source'], 'image', artifacts) ?? '[image]');
    } else if (item['type'] === 'document') {
      parts.push(recordArtifact(item['source'], 'document', artifacts) ?? '[document]');
    }
  }
  return sanitizeClaudeText(parts.join('\n\n'));
}

function isDiscarded(line: Line): boolean {
  const type = line['type'];
  if (typeof type === 'string' && DISCARD_TYPES.has(type)) return true;
  return type === 'system' && typeof line['subtype'] === 'string' && DISCARD_SUBTYPES.has(line['subtype']);
}

function parseTimestamp(line: Line): number {
  const raw = line['timestamp'];
  if (typeof raw !== 'string') return 0;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Parse the wrapper's JSONL log text into Dirijen messages + view metadata. */
export function parseClaudeTranscript(text: string, sessionId: string): ParsedClaudeTranscript {
  interface RecordEntry {
    line: Line;
    index: number;
  }
  const entries: RecordEntry[] = [];
  text.split('\n').forEach((raw, index) => {
    if (raw.trim() === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    if (isDiscarded(parsed)) return;
    if (parsed['isSidechain'] === true || parsed['isMeta'] === true) return;
    entries.push({ line: parsed, index });
  });

  // Merge assistant chunks sharing the same message id across compaction.
  const merged: RecordEntry[] = [];
  let activeId: string | undefined;
  let activeEntry: RecordEntry | undefined;
  for (const entry of entries) {
    const line = entry.line;
    if (line['type'] === 'assistant' && isRecord(line['message'])) {
      const message = line['message'];
      const id = typeof message['id'] === 'string' ? message['id'] : undefined;
      if (id !== undefined && id === activeId && activeEntry !== undefined) {
        const targetMessage = activeEntry.line['message'];
        if (isRecord(targetMessage)) {
          const prior = Array.isArray(targetMessage['content']) ? targetMessage['content'] : [];
          const next = Array.isArray(message['content']) ? message['content'] : [];
          targetMessage['content'] = [...prior, ...next];
          if (message['stop_reason'] !== undefined) targetMessage['stop_reason'] = message['stop_reason'];
          if (typeof message['model'] === 'string') targetMessage['model'] = message['model'];
          // Preserve each raw record's usage as a separate usage reading.
          if (isRecord(message['usage'])) {
            const usages = Array.isArray(activeEntry.line['__usages'])
              ? (activeEntry.line['__usages'] as unknown[])
              : [];
            usages.push(message['usage']);
            activeEntry.line['__usages'] = usages;
          }
        }
        continue;
      }
      const copy: RecordEntry = {
        line: {
          ...line,
          message: {
            ...message,
            ...(Array.isArray(message['content']) ? { content: [...message['content']] } : {}),
          },
        },
        index: entry.index,
      };
      if (isRecord(message['usage'])) copy.line['__usages'] = [message['usage']];
      merged.push(copy);
      activeId = id;
      activeEntry = copy;
      continue;
    }
    if (!isDiscarded(line)) {
      activeId = undefined;
      activeEntry = undefined;
    }
    merged.push(entry);
  }

  const messages: Message[] = [];
  const artifacts: ClaudeArtifact[] = [];
  const toolById = new Map<string, { block: Extract<Block, { type: 'tool_call' }>; name: string }>();
  const tidNames = new Map<string, string>();
  for (const entry of merged) {
    if (entry.line['type'] === 'assistant' && isRecord(entry.line['message'])) {
      const content = entry.line['message']['content'];
      if (Array.isArray(content)) {
        for (const block of content) {
          if (isRecord(block) && block['type'] === 'tool_use' && typeof block['id'] === 'string') {
            tidNames.set(block['id'], typeof block['name'] === 'string' ? block['name'] : 'unknown');
          }
        }
      }
    }
  }

  let compactSummary = false;
  for (const entry of merged) {
    const line = entry.line;
    const when = parseTimestamp(line);
    if (line['type'] === 'system') {
      if (line['subtype'] === 'compact_boundary') continue;
      const content = line['content'] ?? (isRecord(line['message']) ? line['message']['content'] : undefined);
      const text = typeof content === 'string' ? sanitizeClaudeText(content) : extractTextBlocks(content);
      if (!text || text.trim() === '') continue;
      messages.push({
        id: `native_${entry.index}`,
        sessionId,
        seq: entry.index,
        at: when,
        role: 'system',
        blocks: [{ type: 'text', text }],
      });
      continue;
    }
    if (line['type'] === 'user') {
      const message = line['message'];
      if (!isRecord(message)) continue;
      if (line['isCompactSummary'] === true) {
        compactSummary = true;
        const content = message['content'];
        const summaryText = typeof content === 'string' ? content : (extractTextBlocks(content) ?? '');
        const lines = summaryText ? summaryText.split('\n').length : 0;
        messages.push({
          id: `native_${entry.index}`,
          sessionId,
          seq: entry.index,
          at: when,
          role: 'user',
          blocks: [{ type: 'text', text: `[compact summary — ${lines} lines]` }],
        });
        continue;
      }
      const content = message['content'];
      const nonTool: Block[] = [];
      const toolResults: Array<Record<string, unknown>> = [];
      if (typeof content === 'string') {
        const stripped = stripBriefNoise(sanitizeClaudeText(content));
        if (stripped !== '' && !userShouldHide(stripped)) {
          nonTool.push({ type: 'text', text: stripped });
        }
      } else if (Array.isArray(content)) {
        for (const part of content) {
          if (!isRecord(part)) continue;
          if (part['type'] === 'tool_result') {
            toolResults.push(part);
            continue;
          }
          if (part['type'] === 'text' && typeof part['text'] === 'string') {
            const stripped = stripBriefNoise(sanitizeClaudeText(part['text']));
            if (stripped === '' || userShouldHide(stripped)) continue;
            nonTool.push({ type: 'text', text: stripped });
          } else if (part['type'] === 'image') {
            const label = recordArtifact(part['source'], 'image', artifacts);
            if (label !== undefined) nonTool.push({ type: 'text', text: label });
          } else if (part['type'] === 'document') {
            const label = recordArtifact(part['source'], 'document', artifacts);
            if (label !== undefined) nonTool.push({ type: 'text', text: label });
          }
        }
      }
      if (nonTool.length > 0) {
        messages.push({
          id: `native_${entry.index}`,
          sessionId,
          seq: entry.index,
          at: when,
          role: 'user',
          blocks: nonTool,
        });
      }
      for (const tr of toolResults) {
        const toolUseId = typeof tr['tool_use_id'] === 'string' ? tr['tool_use_id'] : '';
        const entryCall = toolById.get(toolUseId);
        const toolName = entryCall?.name ?? tidNames.get(toolUseId) ?? 'unknown';
        const textOut = toolResultText(tr['content'], toolName, artifacts);
        if (entryCall !== undefined) {
          entryCall.block.status = tr['is_error'] === true ? 'failed' : 'ok';
          entryCall.block.result = tr['content'];
          entryCall.block.output = textOut;
        } else {
          messages.push({
            id: `native_${entry.index}_tool`,
            sessionId,
            seq: entry.index,
            at: when,
            role: 'tool',
            blocks: [{ type: 'text', text: textOut }],
          });
        }
      }
      continue;
    }
    if (line['type'] !== 'assistant') continue;
    const message = line['message'];
    if (!isRecord(message)) continue;
    const blocks: Block[] = [];
    const content = Array.isArray(message['content']) ? message['content'] : [];
    for (const part of content) {
      if (!isRecord(part)) continue;
      const type = part['type'];
      if (type === 'text' && typeof part['text'] === 'string') {
        blocks.push({ type: 'text', text: sanitizeClaudeText(part['text']) });
      } else if (type === 'thinking' && typeof part['thinking'] === 'string') {
        const text = sanitizeClaudeText(part['thinking']);
        if (text.trim() !== '') blocks.push({ type: 'thinking', text });
      } else if (type === 'redacted_thinking') {
        blocks.push({ type: 'thinking', text: '[content redacted by model provider]' });
      } else if (type === 'tool_use' && typeof part['id'] === 'string') {
        const name = typeof part['name'] === 'string' ? part['name'] : 'tool';
        const block: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id: part['id'],
          name,
          input: part['input'],
          status: 'in_progress',
          ...(name === 'TodoWrite' || name === 'ToolSearch' ? { briefHidden: true } : {}),
        };
        toolById.set(part['id'], { block, name });
        blocks.push(block);
      } else if (type === 'image') {
        const label = recordArtifact(part['source'], 'image', artifacts);
        if (label !== undefined) blocks.push({ type: 'text', text: label });
      } else if (type === 'document') {
        const label = recordArtifact(part['source'], 'document', artifacts);
        if (label !== undefined) blocks.push({ type: 'text', text: label });
      }
    }
    const usages = Array.isArray(line['__usages'])
      ? (line['__usages'] as unknown[])
      : isRecord(message['usage'])
        ? [message['usage']]
        : [];
    for (const rawUsage of usages) {
      if (!isRecord(rawUsage)) continue;
      const inputTokens = num(rawUsage['input_tokens']);
      const outputTokens = num(rawUsage['output_tokens']);
      const cacheRead = num(rawUsage['cache_read_input_tokens']);
      const cacheCreate = num(rawUsage['cache_creation_input_tokens']);
      const reasoning = isRecord(rawUsage['output_tokens_details'])
        ? num(rawUsage['output_tokens_details']['thinking_tokens'])
        : undefined;
      const contextTokens =
        inputTokens !== undefined || (cacheCreate ?? 0) > 0 || cacheRead !== undefined
          ? (inputTokens ?? 0) + (cacheCreate ?? 0) + (cacheRead ?? 0)
          : undefined;
      if (
        inputTokens !== undefined ||
        outputTokens !== undefined ||
        cacheRead !== undefined ||
        cacheCreate !== undefined
      ) {
        blocks.push({
          type: 'usage',
          ...(inputTokens !== undefined ? { inputTokens } : {}),
          ...(outputTokens !== undefined ? { outputTokens } : {}),
          ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
          ...(cacheCreate !== undefined ? { cacheWriteTokens: cacheCreate } : {}),
          ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
          ...(contextTokens !== undefined ? { contextTokens } : {}),
        });
      }
    }
    if (blocks.length === 0) continue;
    const out: Message = {
      id: `native_${entry.index}`,
      sessionId,
      seq: entry.index,
      at: when,
      role: 'assistant',
      blocks,
    };
    if (typeof message['model'] === 'string' && message['model'] !== '') out.model = message['model'];
    messages.push(out);
  }
  return { messages, artifacts, compactSummary };
}
