/**
 * agy's own record of a conversation, paged newest-first.
 *
 * Each conversation is a SQLite file, `~/.gemini/<app>/conversations/<id>.db`, whose
 * `steps` table holds one protobuf message per step. The schema is not published, so
 * ONLY the fields observed on real conversations are read (agy 1.5.x), by number:
 *
 *   step_type 14   a user turn            19.2        the text
 *   step_type 15   a model step           20.1        text, 20.7 = a tool call
 *                                         (1 id, 2 name, 3 arguments as JSON)
 *   step_type 132  a tool result          5.4.1       the call id it answers,
 *                                         140.2.1     the result as JSON
 *   every step                            5.1.1       seconds since the epoch
 *
 * Other step types (injected system messages, bookkeeping) are not the conversation
 * and are skipped. A step whose bytes do not parse is skipped too, so a future agy
 * that changes a field degrades to a thinner thread, never an error.
 */

import { join } from 'node:path';
import { normalizeToolEvent, pageNewestFirst, resolveHomeDir } from '@dirijen/harness-kit';
import { createCtx, openSqlDatabase, type SqlDriver } from '@dirijen/platform';
import { mergeToolActivity, toError } from '@dirijen/protocol';
import type {
  AdapterCtx,
  Block,
  Message,
  NativeHistoryPage,
  NativeHistoryRequest,
} from '@dirijen/protocol/adapter';
import { DirijenError, parseJson as parseJsonValue } from '@dirijen/protocol/adapter';
import { findAgyStorePaths } from './agy-sessions.ts';
import { agyTools } from './agy-tools.ts';
import { agyDescriptor } from './descriptor.ts';

interface Field {
  num: number;
  value?: bigint;
  bytes?: Uint8Array;
}

/** Decode one protobuf message's top-level fields; `undefined` if the bytes are not one. */
export function decode(buf: Uint8Array): Field[] | undefined {
  const fields: Field[] = [];
  let i = 0;
  const varint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = buf[i++];
      if (byte === undefined || shift > 63n) throw new DirijenError('ADAPTER_FAILED', 'bad varint');
      result |= BigInt(byte & 127) << shift;
      if ((byte & 128) === 0) return result;
      shift += 7n;
    }
  };
  try {
    while (i < buf.length) {
      const key = varint();
      const num = Number(key >> 3n);
      const wire = Number(key & 7n);
      if (num === 0) return undefined;
      if (wire === 0) fields.push({ num, value: varint() });
      else if (wire === 1) i += 8;
      else if (wire === 5) i += 4;
      else if (wire === 2) {
        const length = Number(varint());
        if (i + length > buf.length) return undefined;
        fields.push({ num, bytes: buf.subarray(i, i + length) });
        i += length;
      } else return undefined;
    }
  } catch {
    return undefined;
  }
  return i === buf.length ? fields : undefined;
}

const utf8 = new TextDecoder();

/** The first sub-message at `path` (field numbers), or the string at its end. */
function dig(buf: Uint8Array | undefined, ...path: number[]): Uint8Array | undefined {
  let current = buf;
  for (const num of path) {
    if (!current) return undefined;
    const field = decode(current)?.find((f) => f.num === num && f.bytes !== undefined);
    current = field?.bytes;
  }
  return current;
}

const textAt = (buf: Uint8Array | undefined, ...path: number[]): string | undefined => {
  const bytes = dig(buf, ...path);
  return bytes === undefined ? undefined : utf8.decode(bytes);
};

function secondsAt(buf: Uint8Array): number {
  const stamp = dig(buf, 5, 1);
  const seconds = stamp ? decode(stamp)?.find((f) => f.num === 1)?.value : undefined;
  return seconds === undefined ? 0 : Number(seconds) * 1000;
}

export interface AgyStep {
  idx: number;
  type: number;
  payload: Uint8Array;
}

function parseJsonOrText(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  const parsed = parseJsonValue(text);
  return parsed === undefined ? text : parsed;
}

/** The steps -> the thread. Pure, so it is tested against encoded fixtures. */
export function messagesFromSteps(steps: AgyStep[], sessionId: string): Message[] {
  const messages: Message[] = [];
  const calls = new Map<string, Extract<Block, { type: 'tool_call' }>>();
  let assistant: Message | undefined;

  for (const step of steps) {
    const at = secondsAt(step.payload);
    if (step.type === 14) {
      const text = textAt(step.payload, 19, 2);
      assistant = undefined;
      if (text === undefined || text.trim() === '') continue;
      messages.push({
        id: `native_${step.idx}`,
        sessionId,
        seq: step.idx,
        at,
        role: 'user',
        blocks: [{ type: 'text', text }],
      });
    } else if (step.type === 15) {
      const body = dig(step.payload, 20);
      if (!body) continue;
      const blocks: Block[] = [];
      const text = textAt(body, 1);
      if (text !== undefined && text.trim() !== '') blocks.push({ type: 'text', text });
      const call = dig(body, 7);
      const id = textAt(call, 1);
      if (id !== undefined) {
        const name = textAt(call, 2) ?? 'tool';
        const input = parseJsonOrText(textAt(call, 3));
        const block: Extract<Block, { type: 'tool_call' }> = {
          type: 'tool_call',
          id,
          name,
          input,
          status: 'in_progress',
        };
        const callEvent = normalizeToolEvent(
          {
            type: 'tool.call',
            id,
            name,
            ...(input !== undefined ? { input } : {}),
          },
          agyTools,
        );
        if (callEvent.type === 'tool.call') {
          const merged = mergeToolActivity(undefined, callEvent.activity);
          if (merged !== undefined) block.activity = merged;
        }
        calls.set(id, block);
        blocks.push(block);
      }
      if (blocks.length === 0) continue;
      // A run of model steps between two user turns is one reply.
      if (!assistant) {
        assistant = { id: `native_${step.idx}`, sessionId, seq: step.idx, at, role: 'assistant', blocks: [] };
        messages.push(assistant);
      }
      assistant.blocks.push(...blocks);
    } else if (step.type === 132) {
      const id = textAt(step.payload, 5, 4, 1);
      const call = id === undefined ? undefined : calls.get(id);
      if (!call) continue;
      const output = textAt(step.payload, 140, 2, 1);
      call.status = 'ok';
      if (output !== undefined) {
        const parsed = parseJsonOrText(output);
        call.result = parsed;
        call.output = output;
        const resultEvent = normalizeToolEvent(
          { type: 'tool.result', id: call.id, name: call.name, status: 'ok', result: parsed },
          agyTools,
        );
        if (resultEvent.type === 'tool.result') {
          const merged = mergeToolActivity(call.activity, resultEvent.activity);
          if (merged !== undefined) call.activity = merged;
        }
      }
    }
  }
  return messages;
}

/** `~/.gemini/<app>/conversations/<id>.db` or `<appDataDir>/conversations/<id>.db`. */
async function findConversation(
  ctx: AdapterCtx,
  nativeId: string,
  home: string,
  appDataDir?: string,
): Promise<string | undefined> {
  if (!/^[A-Za-z0-9-]+$/.test(nativeId)) return undefined;
  if (appDataDir) {
    const direct = join(appDataDir, 'conversations', `${nativeId}.db`);
    const nested = (await findAgyStorePaths(ctx, appDataDir, 'conversations', `${nativeId}.db`))[0];
    return nested ?? direct;
  }
  return (
    await findAgyStorePaths(
      ctx,
      join(home, agyDescriptor.defaultHomeSubpath),
      'conversations',
      `${nativeId}.db`,
    )
  )[0];
}

export async function readAgyHistory(
  opts: NativeHistoryRequest & { sqlDriver?: SqlDriver; appDataDir?: string; ctx?: AdapterCtx },
): Promise<NativeHistoryPage> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const path = await findConversation(
    ctx,
    opts.nativeId,
    resolveHomeDir(opts.env, ctx.homeDir()),
    opts.appDataDir?.trim() || undefined,
  );
  if (!path) return { messages: [] };
  try {
    const db = openSqlDatabase(path, { readonly: true }, opts.sqlDriver);
    try {
      const rows = db.prepare('select idx, step_type, step_payload from steps order by idx').all() as Array<
        Record<string, unknown>
      >;
      const steps: AgyStep[] = [];
      for (const row of rows) {
        const payload = row['step_payload'];
        if (!(payload instanceof Uint8Array)) continue;
        steps.push({ idx: Number(row['idx']), type: Number(row['step_type']), payload });
      }
      return pageNewestFirst(messagesFromSteps(steps, opts.nativeId), opts.cursor, opts.limit);
    } finally {
      db.close();
    }
  } catch (caught) {
    throw toError(caught);
  }
}
