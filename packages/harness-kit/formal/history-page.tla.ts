/**
 * DIRECT — exercises `packages/harness-kit/src/common/history-page.ts`
 * (`pageNewestFirst`).
 *
 * State: `count` (chronological message count 0..3), last `cursor`/`limit`
 * presets, outcome (`ok|invalid_cursor`), returned `pageSeqs`, `nextCursor`.
 * Actions: `setCount`, `page`.
 * Bounds: message counts 0..3, cursor presets covering omitted, valid indexes
 * 0..4, negative, non-integer, empty and non-numeric strings; limit presets
 * covering omitted, 0, negative, fractional, normal 1..3 and 201.
 * Properties: returned messages are a contiguous newest-first slice in
 * chronological order with strictly increasing seqs; limit clamps to 1..200;
 * `nextCursor` is present iff the slice leaves older messages, equals the
 * zero-based index of the oldest served message, and paging with it returns
 * the immediately older disjoint slice; invalid/out-of-range cursors throw
 * without producing a page; count 0 and cursor 0 return empty pages.
 * Exclusions: message body contents, harness transcript retrieval, concurrent
 * appends during paging (cursor indices remain stable for append-only logs),
 * HTTP route validation.
 */
import type { Message } from '@dirijen/protocol/adapter';
import { pageNewestFirst } from '../src/common/history-page.ts';

type Count = 0 | 1 | 2 | 3;
type CursorPreset = 'none' | '0' | '1' | '2' | '3' | '4' | '-1' | 'abc' | '1.5' | 'empty';
type LimitPreset = 'undefined' | '0' | '1' | '2' | '3' | '201' | '-5' | '2.9';

let count: Count = 0;
let cursorPreset: CursorPreset = 'none';
let limitPreset: LimitPreset = 'undefined';
let outcome: 'none' | 'ok' | 'invalid_cursor' = 'none';
let pageSeqs: number[] = [];
let nextCursor: string = 'none';

const messageAt = (seq: number): Message =>
  ({ id: `m${seq}`, sessionId: 's1', seq, at: seq, role: 'user', blocks: [] }) as unknown as Message;

const messagesFor = (n: Count): Message[] => {
  const out: Message[] = [];
  for (let i = 1; i <= n; i += 1) out.push(messageAt(i));
  return out;
};

const cursorValue = (preset: CursorPreset): string | undefined => {
  if (preset === 'none') return undefined;
  if (preset === 'empty') return '';
  return preset;
};

const limitValue = (preset: LimitPreset): number | undefined => {
  if (preset === 'undefined') return undefined;
  if (preset === '0') return 0;
  if (preset === '1') return 1;
  if (preset === '2') return 2;
  if (preset === '3') return 3;
  if (preset === '201') return 201;
  if (preset === '-5') return -5;
  return 2.9;
};

const effectiveSize = (preset: LimitPreset): number => {
  const raw = limitValue(preset);
  const truncated = Math.trunc(raw === undefined ? 40 : raw);
  return Math.min(Math.max(truncated, 1), 200);
};

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

export const setCount = (n: Count) => {
  count = n;
  outcome = 'none';
  pageSeqs = [];
  nextCursor = 'none';
};

export const page = (cursor: CursorPreset, limit: LimitPreset) => {
  cursorPreset = cursor;
  limitPreset = limit;
  try {
    const result = pageNewestFirst(messagesFor(count), cursorValue(cursor), limitValue(limit));
    const seqs: number[] = [];
    for (const message of result.messages) seqs.push(message.seq);
    pageSeqs = seqs;
    nextCursor = result.nextCursor === undefined ? 'none' : result.nextCursor;
    outcome = 'ok';
  } catch {
    pageSeqs = [];
    nextCursor = 'none';
    outcome = 'invalid_cursor';
  }
};

export const pageShapeIsValid = () => {
  if (outcome !== 'ok') return true;
  if (pageSeqs.length > count || pageSeqs.length > 200) return false;
  if (pageSeqs.length > effectiveSize(limitPreset)) return false;
  for (let i = 1; i < pageSeqs.length; i += 1) {
    const prev = pageSeqs[i - 1];
    const next = pageSeqs[i];
    if (prev === undefined || next === undefined || next !== prev + 1) return false;
  }
  if (pageSeqs.length === 0) {
    return nextCursor === 'none' && (count === 0 || cursorPreset === '0' || cursorPreset === 'empty');
  }
  const first = pageSeqs[0];
  const last = pageSeqs[pageSeqs.length - 1];
  if (first === undefined || last === undefined) return false;
  if (first < 1 || last > count) return false;
  if (nextCursor === 'none') return first === 1;
  return nextCursor === String(first - 1);
};

export const cursorErrorsAreExpected = () => {
  if (outcome === 'none') return true;
  const invalid = outcome === 'invalid_cursor';
  if (cursorPreset === 'none' || cursorPreset === '0' || cursorPreset === 'empty') return !invalid;
  if (cursorPreset === '1') return invalid === count < 1;
  if (cursorPreset === '2') return invalid === count < 2;
  if (cursorPreset === '3') return invalid === count < 3;
  if (cursorPreset === '4') return invalid === count < 4;
  return invalid;
};

export const nextCursorPagesOlderSlice = () => {
  if (outcome !== 'ok' || nextCursor === 'none') return true;
  const next = pageNewestFirst(messagesFor(count), nextCursor, limitValue(limitPreset));
  const seqs: number[] = [];
  for (const message of next.messages) seqs.push(message.seq);
  if (pageSeqs.length === 0) return seqs.length === 0;
  const first = pageSeqs[0];
  if (first === undefined) return false;
  for (const seq of seqs) {
    if (seq >= first) return false;
  }
  if (seqs.length === 0) return first === 1;
  const last = seqs[seqs.length - 1];
  return (
    last === first - 1 &&
    sameNumbers(
      seqs,
      seqs.slice().sort((a, b) => a - b),
    )
  );
};
