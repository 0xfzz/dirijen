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
import { normalizeToolHistoryBlock, pageNewestFirst, resolveHomeDir } from '@dirijen/harness-kit';
import { normalizeTranscriptText, normalizeTranscriptUserText } from '@dirijen/harness-kit/normalize';
import { createCtx, openSqlDatabase, type SqlDriver } from '@dirijen/platform';
import { toError } from '@dirijen/protocol';
import type {
  AdapterCtx,
  Block,
  Message,
  NativeHistoryPage,
  NativeHistoryRequest,
} from '@dirijen/protocol/adapter';
import { DirijenError, parseJson as parseJsonValue } from '@dirijen/protocol/adapter';
import { isInternalAgyTool, normalizeAgyToolOutput, sanitizeAgyValue } from './agy-normalize.ts';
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

interface AgyFoldState {
  sessionId: string;
  messages: Message[];
  calls: Map<string, Extract<Block, { type: 'tool_call' }>>;
  assistant: Message | undefined;
}

function agyToolCall(body: Uint8Array): Extract<Block, { type: 'tool_call' }> | undefined {
  const call = dig(body, 7);
  const id = textAt(call, 1);
  if (id === undefined) return undefined;
  const name = textAt(call, 2) ?? 'tool';
  const block: Extract<Block, { type: 'tool_call' }> = {
    type: 'tool_call',
    id,
    name,
    input: sanitizeAgyValue(parseJsonOrText(textAt(call, 3))),
    status: 'in_progress',
    ...(isInternalAgyTool(name) ? { briefHidden: true } : {}),
  };
  normalizeToolHistoryBlock(block, agyTools);
  return block;
}

function foldAgyUserStep(step: AgyStep, at: number, state: AgyFoldState): void {
  state.assistant = undefined;
  const rawText = textAt(step.payload, 19, 2);
  const text = rawText === undefined ? undefined : normalizeTranscriptUserText(rawText);
  if (text === undefined) return;
  state.messages.push({
    id: `native_${step.idx}`,
    sessionId: state.sessionId,
    seq: step.idx,
    at,
    role: 'user',
    blocks: [{ type: 'text', text }],
  });
}

function foldAgyAssistantStep(step: AgyStep, at: number, state: AgyFoldState): void {
  const body = dig(step.payload, 20);
  if (!body) return;
  const blocks: Block[] = [];
  const rawText = textAt(body, 1);
  const text = rawText === undefined ? undefined : normalizeTranscriptText(rawText);
  if (text !== undefined && text.trim() !== '') blocks.push({ type: 'text', text });
  const call = agyToolCall(body);
  if (call) {
    state.calls.set(call.id, call);
    blocks.push(call);
  }
  if (blocks.length === 0) return;
  // A run of model steps between two user turns is one reply.
  if (!state.assistant) {
    state.assistant = {
      id: `native_${step.idx}`,
      sessionId: state.sessionId,
      seq: step.idx,
      at,
      role: 'assistant',
      blocks: [],
    };
    state.messages.push(state.assistant);
  }
  state.assistant.blocks.push(...blocks);
}

function attachAgyToolResult(step: AgyStep, state: AgyFoldState): void {
  const id = textAt(step.payload, 5, 4, 1);
  const call = id === undefined ? undefined : state.calls.get(id);
  if (!call) return;
  call.status = 'ok';
  const rawOutput = textAt(step.payload, 140, 2, 1);
  if (rawOutput !== undefined) {
    const output = normalizeAgyToolOutput(rawOutput, call.name);
    call.result = sanitizeAgyValue(parseJsonOrText(output));
    call.output = output;
  }
  normalizeToolHistoryBlock(call, agyTools);
}

/** The steps -> the thread. Pure, so it is tested against encoded fixtures. */
export function messagesFromSteps(steps: AgyStep[], sessionId: string): Message[] {
  const state: AgyFoldState = { sessionId, messages: [], calls: new Map(), assistant: undefined };
  for (const step of steps) {
    const at = secondsAt(step.payload);
    if (step.type === 14) foldAgyUserStep(step, at, state);
    else if (step.type === 15) foldAgyAssistantStep(step, at, state);
    else if (step.type === 132) attachAgyToolResult(step, state);
  }
  return state.messages;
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

const SQL_BATCH_ROWS = 256;

interface AgyMessageGroup {
  messages: Message[];
  oldestIdx: number;
}

function messageGroup(steps: AgyStep[], sessionId: string): AgyMessageGroup {
  const first = steps[0];
  if (first === undefined) return { messages: [], oldestIdx: 0 };
  const oldestIdx = steps.reduce((oldest, step) => Math.min(oldest, step.idx), first.idx);
  return {
    messages: messagesFromSteps(steps, sessionId),
    oldestIdx,
  };
}

function stepFromRow(row: Record<string, unknown>): AgyStep | undefined {
  const payload = row['step_payload'];
  if (!(payload instanceof Uint8Array)) return undefined;
  return { idx: Number(row['idx']), type: Number(row['step_type']), payload };
}

interface AgyWindowState {
  limit: number;
  groups: AgyMessageGroup[];
  pageSize: number;
  pageClosed: boolean;
  hasOlder: boolean;
}

function acceptAgyGroup(state: AgyWindowState, steps: AgyStep[], sessionId: string): boolean {
  if (steps.length === 0) return false;
  const group = messageGroup(steps, sessionId);
  if (group.messages.length === 0) return false;
  if (state.pageClosed || (state.pageSize > 0 && state.pageSize + group.messages.length > state.limit)) {
    state.pageClosed = true;
    state.hasOlder = true;
    return true;
  }
  state.groups.push(group);
  state.pageSize += group.messages.length;
  return false;
}

function readAgyRows(
  db: ReturnType<typeof openSqlDatabase>,
  before: number | undefined,
): Array<Record<string, unknown>> {
  if (before === undefined) {
    return db
      .prepare('select idx, step_type, step_payload from steps order by idx desc limit ?')
      .all(SQL_BATCH_ROWS) as Array<Record<string, unknown>>;
  }
  return db
    .prepare('select idx, step_type, step_payload from steps where idx < ? order by idx desc limit ?')
    .all(before, SQL_BATCH_ROWS) as Array<Record<string, unknown>>;
}

function agyWindowPage(state: AgyWindowState): NativeHistoryPage {
  const oldestIdx =
    state.groups.length > 0 ? Math.min(...state.groups.map((group) => group.oldestIdx)) : undefined;
  const messages = state.groups.reverse().flatMap((group) => group.messages);
  return {
    messages,
    ...(state.hasOlder && oldestIdx !== undefined ? { nextCursor: String(oldestIdx) } : {}),
  };
}

/**
 * Read bounded reverse SQL batches, closing each page at a native user/model
 * boundary so a tool result never loses its call at a cursor cut.
 */
function readAgyWindow(
  db: ReturnType<typeof openSqlDatabase>,
  sessionId: string,
  cursor: string | undefined,
  requestedLimit: number | undefined,
): NativeHistoryPage {
  const window = pageNewestFirst(cursor, requestedLimit);
  const state: AgyWindowState = {
    limit: window.limit,
    groups: [],
    pageSize: 0,
    pageClosed: false,
    hasOlder: false,
  };
  let before = window.end;
  let currentReverse: AgyStep[] = [];
  let done = false;

  while (!done) {
    const rows = readAgyRows(db, before);
    if (rows.length === 0) break;
    for (const row of rows) {
      before = Number(row['idx']);
      const step = stepFromRow(row);
      if (!step) continue;
      currentReverse.push(step);
      if (step.type === 14) {
        done = acceptAgyGroup(state, currentReverse.reverse(), sessionId);
        currentReverse = [];
        if (done) break;
      }
    }
    if (done || rows.length < SQL_BATCH_ROWS) break;
  }

  // Models preceding the first persisted user step are one final native run.
  if (!done && currentReverse.length > 0) acceptAgyGroup(state, currentReverse.reverse(), sessionId);
  return agyWindowPage(state);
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
      return readAgyWindow(db, opts.nativeId, opts.cursor, opts.limit);
    } finally {
      db.close();
    }
  } catch (caught) {
    throw toError(caught);
  }
}
