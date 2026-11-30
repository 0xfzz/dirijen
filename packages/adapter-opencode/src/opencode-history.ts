/**
 * opencode's own record of a conversation, paged newest-first.
 *
 * `opencode export <id>` prints `{ info, messages: [{ info, parts }] }`. A `parts`
 * entry is `text`, `reasoning`, or `tool` (one part carries the call AND its
 * result, `state.status` + `state.input` + `state.output`); `step-start` and
 * `step-finish` are bookkeeping, not conversation.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Block, Message, NativeHistoryPage, NativeHistoryRequest } from '@dirijen/core/adapter';
import { pageNewestFirst } from '@dirijen/exec';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An export document -> the thread. Pure, so it is tested against recorded JSON. */
export function messagesFromExport(doc: unknown, sessionId: string): Message[] {
  if (!isObj(doc) || !Array.isArray(doc.messages)) return [];
  const out: Message[] = [];
  doc.messages.forEach((entry, index) => {
    if (!isObj(entry) || !isObj(entry.info) || !Array.isArray(entry.parts)) return;
    const role = entry.info.role === 'user' ? 'user' : 'assistant';
    const created =
      isObj(entry.info.time) && typeof entry.info.time.created === 'number' ? entry.info.time.created : 0;
    const blocks: Block[] = [];
    for (const part of entry.parts) {
      if (!isObj(part)) continue;
      if (part.type === 'text' && typeof part.text === 'string' && part.text !== '') {
        blocks.push({ type: 'text', text: part.text });
      } else if (part.type === 'reasoning' && typeof part.text === 'string' && part.text !== '') {
        blocks.push({ type: 'thinking', text: part.text });
      } else if (part.type === 'tool' && typeof part.callID === 'string') {
        const state = isObj(part.state) ? part.state : {};
        const status =
          state.status === 'completed' ? 'ok' : state.status === 'error' ? 'failed' : 'in_progress';
        blocks.push({
          type: 'tool_call',
          id: part.callID,
          name: typeof part.tool === 'string' ? part.tool : 'tool',
          input: state.input,
          status,
          ...(typeof state.output === 'string' ? { output: state.output } : {}),
        });
      }
    }
    if (blocks.length === 0) return;
    const message: Message = { id: `native_${index}`, sessionId, seq: index, at: created, role, blocks };
    if (role === 'assistant' && typeof entry.info.modelID === 'string') message.model = entry.info.modelID;
    out.push(message);
  });
  return out;
}

/**
 * `opencode export` is run with stdout redirected to a FILE, never a pipe: it exits
 * without draining a pipe, so a large session arrived truncated mid-string (254 KB of
 * an 8.3 MB export) and failed to parse. A file has no such limit.
 */
export async function readOpencodeHistory(opts: NativeHistoryRequest): Promise<NativeHistoryPage> {
  // The id is passed as one argv element, but an id that is not a plain token is not ours.
  if (!/^[A-Za-z0-9_-]+$/.test(opts.nativeId)) return { messages: [] };
  const dir = await mkdtemp(join(tmpdir(), 'opencode-export-'));
  const file = join(dir, 'export.json');
  try {
    const fd = openSync(file, 'w');
    let status: number | null;
    try {
      status = spawnSync('opencode', ['export', opts.nativeId], {
        stdio: ['ignore', fd, 'ignore'],
        timeout: 60_000,
        env: { ...process.env, ...opts.env },
      }).status;
    } finally {
      closeSync(fd);
    }
    if (status !== 0) return { messages: [] };
    const doc: unknown = JSON.parse(await readFile(file, 'utf8'));
    return pageNewestFirst(messagesFromExport(doc, opts.nativeId), opts.cursor, opts.limit);
  } catch {
    return { messages: [] };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
