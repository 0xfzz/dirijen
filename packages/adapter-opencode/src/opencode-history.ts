/**
 * opencode's own record of a conversation, paged newest-first.
 *
 * OpenCode v2 (`opencode session export <id>`) prints `{ info, messages }`:
 *   - `user`: `{ id, time: { created }, type: 'user', text }`
 *   - `assistant`: `{ id, time: { created }, type: 'assistant', model: { id, providerID }, content: [...] }`
 *     where `content` entries are `text`, `reasoning`, or `tool` (`id`, `name`, `state.status`, `state.input`, `state.content` / `state.output` / `state.error`)
 *   - `system`: harness-injected notices (skipped, not part of user/assistant transcript)
 *
 * Legacy v1 (`{ info: { role, time, modelID }, parts }`) is kept as a fallback
 * for exports created before v2.
 */

import { isRecord, normalizeToolHistoryBlock, num, pageNewestFirst } from '@dirijen/harness-kit';
import { normalizeTranscriptText, sanitizeTranscriptMedia } from '@dirijen/harness-kit/normalize';
import { consumeObjectStream, createCtx, mapObjectStream, type StreamPipelineStage } from '@dirijen/platform';
import { toError } from '@dirijen/protocol';
import {
  type AdapterCtx,
  type Block,
  type ByteStream,
  DirijenError,
  type Message,
  type NativeHistoryPage,
  type NativeHistoryRequest,
} from '@dirijen/protocol/adapter';
import parser from 'stream-json';
import { pick } from 'stream-json/filters/pick.js';
import { type StreamValuesItem, streamValues } from 'stream-json/streamers/stream-values.js';
import { opencodeDescriptor } from './descriptor.ts';
import {
  isInternalOpencodeTool,
  normalizeOpencodeToolOutput,
  normalizeOpencodeUserText,
  opencodeMediaPlaceholder,
} from './opencode-normalize.ts';
import { opencodeTools } from './opencode-tools.ts';

const EXPORT_TIMEOUT_MS = opencodeDescriptor.timeouts.exportMs;
const EXPORT_CHUNK_BYTES = 16 * 1024;
const EXPORT_MAX_DEPTH = 256;
const EXPORT_MAX_PACKED_UTF16 = 8 * 1024 * 1024;

/*
 * Parsing retains bounded chunks and one assembled entry alongside the count-
 * limited history window. Message payloads are never truncated: one entry or
 * returned page can still be large through many individually permitted fields.
 */

/** A history request plus the runtime it runs on. */
export interface ReadOpencodeHistoryOptions extends NativeHistoryRequest {
  /** Override the `opencode` binary path when customized via launch settings. */
  binary?: string;
  /** The runtime to spawn with. Defaults to a quiet context; the process group is its own. */
  ctx?: AdapterCtx;
  /** Cancels the export and stops the whole process tree. */
  signal?: AbortSignal;
}

function toolOutputFrom(state: Record<string, unknown>): string | undefined {
  if (typeof state['output'] === 'string') return state['output'];
  if (Array.isArray(state['content'])) {
    const parts = state['content']
      .filter(
        (item): item is Record<string, unknown> =>
          isRecord(item) && typeof item['text'] === 'string' && item['text'] !== '',
      )
      .map((item) => item['text'] as string);
    if (parts.length > 0) return parts.join('\n');
  }
  if (state['status'] === 'error' && typeof state['error'] === 'string' && state['error'] !== '')
    return state['error'];
  return undefined;
}

function blocksFromParts(parts: unknown[], role: 'user' | 'assistant'): Block[] {
  const blocks: Block[] = [];
  for (const part of parts) {
    if (!isRecord(part)) continue;
    if (part['type'] === 'text' && typeof part['text'] === 'string' && part['text'] !== '') {
      if (role === 'user') {
        const normalized = normalizeOpencodeUserText(part['text']);
        if (normalized !== undefined && normalized !== '') {
          blocks.push({ type: 'text', text: normalized });
        }
      } else {
        const normalized = normalizeTranscriptText(part['text']);
        if (normalized !== '') blocks.push({ type: 'text', text: normalized });
      }
    } else if (part['type'] === 'reasoning' && typeof part['text'] === 'string' && part['text'] !== '') {
      const normalized = normalizeTranscriptText(part['text']);
      if (normalized !== '') blocks.push({ type: 'thinking', text: normalized });
    } else if (
      part['type'] === 'image' ||
      part['type'] === 'file' ||
      part['type'] === 'document' ||
      part['type'] === 'attachment'
    ) {
      const placeholder = opencodeMediaPlaceholder(part);
      if (placeholder !== undefined) blocks.push({ type: 'text', text: placeholder });
    } else if (part['type'] === 'tool') {
      const id =
        typeof part['id'] === 'string'
          ? part['id']
          : typeof part['callID'] === 'string'
            ? part['callID']
            : '';
      if (!id) continue;
      const state = isRecord(part['state']) ? part['state'] : {};
      const status =
        state['status'] === 'completed' ? 'ok' : state['status'] === 'error' ? 'failed' : 'in_progress';
      const name =
        typeof part['name'] === 'string'
          ? part['name']
          : typeof part['tool'] === 'string'
            ? part['tool']
            : 'tool';
      const rawOutput = toolOutputFrom(state);
      const output = rawOutput === undefined ? undefined : normalizeOpencodeToolOutput(rawOutput, name);
      const rawTitle =
        typeof state['title'] === 'string' && state['title'] !== ''
          ? state['title']
          : typeof part['title'] === 'string' && part['title'] !== ''
            ? part['title']
            : undefined;
      const title = rawTitle === undefined ? undefined : normalizeTranscriptText(rawTitle);
      const meta = isRecord(state['metadata']) ? state['metadata'] : undefined;
      const filediff = meta && isRecord(meta['filediff']) ? meta['filediff'] : undefined;
      const input = sanitizeTranscriptMedia(state['input']);
      const toolBlock: Extract<Block, { type: 'tool_call' }> = {
        type: 'tool_call',
        id,
        name,
        input,
        status,
        ...(title !== undefined ? { title } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(filediff !== undefined ? { result: sanitizeTranscriptMedia({ metadata: { filediff } }) } : {}),
        ...(isInternalOpencodeTool(name) ? { briefHidden: true } : {}),
      };
      normalizeToolHistoryBlock(toolBlock, opencodeTools);
      blocks.push(toolBlock);
    }
  }
  return blocks;
}

function modelFromEntry(entry: Record<string, unknown>): string | undefined {
  if (typeof entry['model'] === 'string' && entry['model'] !== '') return entry['model'];
  if (isRecord(entry['model']) && typeof entry['model']['id'] === 'string' && entry['model']['id'] !== '') {
    const provider = typeof entry['model']['providerID'] === 'string' ? entry['model']['providerID'] : '';
    return provider && !entry['model']['id'].includes('/')
      ? `${provider}/${entry['model']['id']}`
      : entry['model']['id'];
  }
  return undefined;
}

function usageBlockFromTokens(raw: unknown): Extract<Block, { type: 'usage' }> | undefined {
  if (!isRecord(raw)) return undefined;
  const inputTokens = num(raw['input']);
  const outputTokens = num(raw['output']);
  const cache = isRecord(raw['cache']) ? raw['cache'] : undefined;
  const cacheRead = num(cache?.['read']);
  const cacheWrite = num(cache?.['write']);
  const reasoningTokens = num(raw['reasoning']);
  const contextTokens =
    inputTokens !== undefined || cacheRead !== undefined || (cacheWrite !== undefined && cacheWrite > 0)
      ? (inputTokens ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
      : undefined;
  if (inputTokens === undefined && outputTokens === undefined && contextTokens === undefined) {
    return undefined;
  }
  return {
    type: 'usage',
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
  };
}

function messageFromExportEntry(entry: unknown, index: number, sessionId: string): Message | undefined {
  if (!isRecord(entry)) return undefined;

  // v2 export shape: top-level `type` (`user` | `assistant` | `system`), `text` / `content`.
  if (typeof entry['type'] === 'string' && !isRecord(entry['info'])) {
    if (entry['type'] !== 'user' && entry['type'] !== 'assistant') return undefined;
    const role = entry['type'];
    const created =
      isRecord(entry['time']) && typeof entry['time']['created'] === 'number' ? entry['time']['created'] : 0;
    const blocks: Block[] = Array.isArray(entry['content'])
      ? blocksFromParts(entry['content'], role)
      : typeof entry['text'] === 'string' && entry['text'] !== ''
        ? (() => {
            if (role === 'user') {
              const normalized = normalizeOpencodeUserText(entry['text']);
              return normalized === undefined || normalized === ''
                ? []
                : [{ type: 'text' as const, text: normalized }];
            }
            const normalized = normalizeTranscriptText(entry['text']);
            return normalized === '' ? [] : [{ type: 'text' as const, text: normalized }];
          })()
        : [];
    if (blocks.length === 0) return undefined;
    const message: Message = { id: `native_${index}`, sessionId, seq: index, at: created, role, blocks };
    if (role === 'assistant') {
      const model = modelFromEntry(entry);
      if (model) message.model = model;
      const usage = usageBlockFromTokens(entry['tokens']);
      if (usage) blocks.push(usage);
    }
    return message;
  }

  // Legacy v1 fallback: `{ info: { role, time, modelID }, parts }`.
  if (!isRecord(entry['info']) || !Array.isArray(entry['parts'])) return undefined;
  const info = entry['info'];
  const role = info['role'] === 'user' ? 'user' : 'assistant';
  const created =
    isRecord(info['time']) && typeof info['time']['created'] === 'number' ? info['time']['created'] : 0;
  const blocks = blocksFromParts(entry['parts'], role);
  if (blocks.length === 0) return undefined;
  const message: Message = { id: `native_${index}`, sessionId, seq: index, at: created, role, blocks };
  if (role === 'assistant') {
    if (typeof info['modelID'] === 'string') message.model = info['modelID'];
    const usage = usageBlockFromTokens(info['tokens']);
    if (usage) blocks.push(usage);
  }
  return message;
}

/** An export document -> the thread. Pure, so it is tested against recorded JSON. */
export function messagesFromExport(doc: unknown, sessionId: string): Message[] {
  if (!isRecord(doc) || !Array.isArray(doc['messages'])) return [];
  const out: Message[] = [];
  doc['messages'].forEach((entry, index) => {
    const message = messageFromExportEntry(entry, index, sessionId);
    if (message) out.push(message);
  });
  return out;
}

async function drainStream(stream: AsyncIterable<unknown>): Promise<void> {
  try {
    for await (const _chunk of stream) {
      /* drain stderr to avoid pipe backpressure */
    }
  } catch {
    /* pipe closed with child */
  }
}

/**
 * Keep host chunks small enough that the parser's packed-value cap also applies
 * when a fake or process runtime offers an entire large scalar in one chunk.
 */
async function* exportByteChunks(stream: ByteStream): AsyncIterable<Uint8Array> {
  const encoder = new TextEncoder();
  for await (const chunk of stream) {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    for (let offset = 0; offset < bytes.byteLength; offset += EXPORT_CHUNK_BYTES) {
      yield bytes.subarray(offset, Math.min(offset + EXPORT_CHUNK_BYTES, bytes.byteLength));
    }
  }
}

interface ExportToken {
  name: string;
  value?: unknown;
}

/** Validate the one root field the incremental path consumes, before any entries are selected. */
function exportRootGuard(): StreamPipelineStage {
  let depth = 0;
  let messagesSeen = false;
  let expectsMessagesArray = false;
  return mapObjectStream((token: ExportToken): ExportToken => {
    if (expectsMessagesArray) {
      if (token.name !== 'startArray') {
        throw new SyntaxError('OpenCode export field "messages" must be an array');
      }
      expectsMessagesArray = false;
    }
    if (token.name === 'keyValue' && depth === 1 && token.value === 'messages') {
      if (messagesSeen) {
        throw new SyntaxError('OpenCode export contains duplicate root "messages" fields');
      }
      messagesSeen = true;
      expectsMessagesArray = true;
    }
    if (token.name === 'startObject' || token.name === 'startArray') depth += 1;
    else if (token.name === 'endObject' || token.name === 'endArray') depth -= 1;
    return token;
  });
}

/** Parse just `messages.<index>` values; ignored root subtrees are never assembled. */
async function parseExportEntries(
  stream: ByteStream,
  onEntry: (entry: unknown, index: number) => void,
): Promise<void> {
  await consumeObjectStream(
    exportByteChunks(stream),
    [
      parser({ maxDepth: EXPORT_MAX_DEPTH, maxPackedLength: EXPORT_MAX_PACKED_UTF16 }),
      exportRootGuard(),
      pick.asStream({ filter: /^messages\.\d+$/ }),
      streamValues.asStream(),
    ],
    (item: StreamValuesItem) => onEntry(item.value, item.key),
  );
}

/**
 * Stream one export through the injected child and retain only converted entries.
 * A parse/stream failure is reported only after the child status is known, so a
 * nonzero export never turns into a successful partial page.
 */
async function runExport(
  ctx: AdapterCtx,
  cmd: string,
  args: string[],
  onEntry: (entry: unknown, index: number) => void,
  env?: Record<string, string>,
  signal?: AbortSignal,
): Promise<void> {
  const child = ctx.spawn(cmd, args, {
    ...(env === undefined ? {} : { env }),
    ...(signal ? { signal } : {}),
  });
  // Stays armed through the exit await: a process that closes stdout but lingers
  // must still be stopped rather than waited on forever.
  const timeout = AbortSignal.timeout(EXPORT_TIMEOUT_MS);
  const onTimeout = (): void => {
    void child.stop();
  };
  timeout.addEventListener('abort', onTimeout, { once: true });
  if (timeout.aborted) onTimeout();
  const stderrDrain = drainStream(child.stderr);
  let parseFailure: { error: unknown } | undefined;
  try {
    try {
      await parseExportEntries(child.stdout, onEntry);
    } catch (error) {
      parseFailure = { error };
      await child.stop();
    }
    const [status] = await Promise.all([child.exited, stderrDrain]);
    if (status !== 0) {
      throw new DirijenError('ADAPTER_FAILED', `opencode session export failed (exit status ${status})`);
    }
    if (parseFailure) throw parseFailure.error;
  } finally {
    timeout.removeEventListener('abort', onTimeout);
    // SIGTERM the group even after the leader exited: whatever it spawned shares it.
    await child.stop().catch(() => {});
  }
}

/** Read one bounded page directly from the native export's standard output. */
export async function readOpencodeHistory(opts: ReadOpencodeHistoryOptions): Promise<NativeHistoryPage> {
  // The id is passed as one argv element, but an id that is not a plain token is not ours.
  if (!/^[A-Za-z0-9_-]+$/.test(opts.nativeId)) return { messages: [] };
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  try {
    const window = pageNewestFirst(opts.cursor, opts.limit);
    await runExport(
      ctx,
      opts.binary ?? opencodeDescriptor.binary,
      ['session', 'export', opts.nativeId],
      (entry, index) => {
        const message = messageFromExportEntry(entry, index, opts.nativeId);
        if (message) window.add(message);
      },
      opts.env,
      opts.signal,
    );
    return window.page();
  } catch (caught) {
    throw toError(caught);
  }
}
