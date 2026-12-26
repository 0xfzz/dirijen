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

import { join } from 'node:path';
import { isRecord, normalizeToolHistoryBlock, num, pageNewestFirst } from '@dirijen/harness-kit';
import { normalizeTranscriptText, sanitizeTranscriptMedia } from '@dirijen/harness-kit/normalize';
import { createCtx } from '@dirijen/platform';
import { toError } from '@dirijen/protocol';
import {
  type AdapterCtx,
  type Block,
  DirijenError,
  type Message,
  type NativeHistoryPage,
  type NativeHistoryRequest,
} from '@dirijen/protocol/adapter';
import { opencodeDescriptor } from './descriptor.ts';
import {
  isInternalOpencodeTool,
  normalizeOpencodeToolOutput,
  normalizeOpencodeUserText,
  opencodeMediaPlaceholder,
} from './opencode-normalize.ts';
import { opencodeTools } from './opencode-tools.ts';

const EXPORT_TIMEOUT_MS = opencodeDescriptor.timeouts.exportMs;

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

/** An export document -> the thread. Pure, so it is tested against recorded JSON. */
export function messagesFromExport(doc: unknown, sessionId: string): Message[] {
  if (!isRecord(doc) || !Array.isArray(doc['messages'])) return [];
  const out: Message[] = [];
  doc['messages'].forEach((entry, index) => {
    if (!isRecord(entry)) return;

    // v2 export shape: top-level `type` (`user` | `assistant` | `system`), `text` / `content`.
    if (typeof entry['type'] === 'string' && !isRecord(entry['info'])) {
      if (entry['type'] !== 'user' && entry['type'] !== 'assistant') return;
      const role = entry['type'];
      const created =
        isRecord(entry['time']) && typeof entry['time']['created'] === 'number'
          ? entry['time']['created']
          : 0;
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
      if (blocks.length === 0) return;
      const message: Message = { id: `native_${index}`, sessionId, seq: index, at: created, role, blocks };
      if (role === 'assistant') {
        const model = modelFromEntry(entry);
        if (model) message.model = model;
        const usage = usageBlockFromTokens(entry['tokens']);
        if (usage) blocks.push(usage);
      }
      out.push(message);
      return;
    }

    // Legacy v1 fallback: `{ info: { role, time, modelID }, parts }`.
    if (!isRecord(entry['info']) || !Array.isArray(entry['parts'])) return;
    const role = entry['info']['role'] === 'user' ? 'user' : 'assistant';
    const created =
      isRecord(entry['info']['time']) && typeof entry['info']['time']['created'] === 'number'
        ? entry['info']['time']['created']
        : 0;
    const blocks = blocksFromParts(entry['parts'], role);
    if (blocks.length === 0) return;
    const message: Message = { id: `native_${index}`, sessionId, seq: index, at: created, role, blocks };
    if (role === 'assistant') {
      if (typeof entry['info']['modelID'] === 'string') message.model = entry['info']['modelID'];
      const usage = usageBlockFromTokens(entry['info']['tokens']);
      if (usage) blocks.push(usage);
    }
    out.push(message);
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
 * Run the export with its stdout streamed to `file`, then report the exit status.
 *
 * `ctx.spawn` gives this the process-group stop the raw child lacked (a `kill`
 * reached only the leader, orphaning anything `opencode` spawned) and a stdin
 * guard. Streaming to a file keeps a multi-megabyte export off the heap.
 */
async function runToFile(
  ctx: AdapterCtx,
  cmd: string,
  args: string[],
  file: string,
  env?: Record<string, string>,
  signal?: AbortSignal,
): Promise<number> {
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
  const encoder = new TextEncoder();
  const stderrDrain = drainStream(child.stderr);
  try {
    try {
      const handle = await ctx.fs.open(file, 'w');
      try {
        for await (const chunk of child.stdout) {
          const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
          let offset = 0;
          while (offset < bytes.byteLength) {
            const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset);
            offset += bytesWritten;
          }
        }
      } finally {
        await handle.close();
      }
    } catch {
      // stdout closed early or the write failed; the exit status is the real report.
      await child.stop();
    }
    const [status] = await Promise.all([child.exited, stderrDrain]);
    return status;
  } finally {
    timeout.removeEventListener('abort', onTimeout);
    // SIGTERM the group even after the leader exited: whatever it spawned shares it.
    await child.stop().catch(() => {});
  }
}

/**
 * `opencode session export` runs with stdout redirected to a FILE, never a pipe,
 * avoiding pipe truncation on multi-megabyte exports.
 */
export async function readOpencodeHistory(opts: ReadOpencodeHistoryOptions): Promise<NativeHistoryPage> {
  // The id is passed as one argv element, but an id that is not a plain token is not ours.
  if (!/^[A-Za-z0-9_-]+$/.test(opts.nativeId)) return { messages: [] };
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const dir = await ctx.fs.mkdtemp(join(ctx.tmpDir(), 'opencode-export-'));
  const file = join(dir, 'export.json');
  try {
    const status = await runToFile(
      ctx,
      opts.binary ?? opencodeDescriptor.binary,
      ['session', 'export', opts.nativeId],
      file,
      opts.env,
      opts.signal,
    );
    if (status !== 0) {
      throw new DirijenError('ADAPTER_FAILED', `opencode session export failed (exit status ${status})`);
    }
    const doc: unknown = JSON.parse(await ctx.fs.readFile(file, 'utf8'));
    return pageNewestFirst(messagesFromExport(doc, opts.nativeId), opts.cursor, opts.limit);
  } catch (caught) {
    throw toError(caught);
  } finally {
    await ctx.fs.rm(dir, { recursive: true, force: true });
  }
}
