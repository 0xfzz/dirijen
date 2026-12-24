/**
 * Bounded in-memory log ring buffer for `@dirijen/web`.
 *
 * Captures `@dirijen/protocol`'s `[dirijen:<level>]` diagnostic lines written to
 * stderr alongside web-server events so operators and the UI can inspect live
 * server + core logs over HTTP and SSE without modifying `@dirijen/protocol`.
 */

import { isRecord } from '@dirijen/protocol';
import type { LogEntry, LogLevel, LogSource } from '@dirijen/web-sdk';

export interface LogQuery {
  afterId?: number | undefined;
  level?: LogLevel | undefined;
  source?: LogSource | undefined;
  limit?: number | undefined;
}

const LOG_PREFIX_RE = /^\[dirijen:(debug|info|warn|error)\]\s+(.*)$/;
const DEFAULT_MAX_ENTRIES = 1000;

/** Parse one `[dirijen:<level>] ...` line emitted by core's logger. */
export function parseCoreLogLine(
  line: string,
): { level: LogLevel; message: string; data?: Record<string, unknown> } | null {
  const match = LOG_PREFIX_RE.exec(line);
  if (match === null) return null;

  const level = match[1] as LogLevel;
  const raw = (match[2] ?? '').trim();
  if (raw === '') return { level, message: '(empty)' };

  try {
    const parsed: unknown = JSON.parse(raw);
    if (isRecord(parsed)) {
      const { msg, ...rest } = parsed;
      const message = typeof msg === 'string' && msg.trim() !== '' ? msg : raw;
      return Object.keys(rest).length > 0 ? { level, message, data: rest } : { level, message };
    }
  } catch {
    // Plain text message rather than JSON payload.
  }

  return { level, message: raw };
}

export class LogBuffer {
  private readonly ring: Array<LogEntry | undefined>;
  private head = 0;
  private count = 0;
  private readonly listeners = new Set<(entry: LogEntry) => void>();
  private readonly maxEntries: number;
  private nextId = 1;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
    this.ring = new Array<LogEntry | undefined>(this.maxEntries);
  }

  push(input: Omit<LogEntry, 'id' | 'ts'> & { ts?: number }): LogEntry {
    const id = this.nextId++;
    const ts = input.ts ?? Date.now();
    const entry: LogEntry =
      input.data === undefined
        ? { id, ts, level: input.level, source: input.source, message: input.message }
        : { id, ts, level: input.level, source: input.source, message: input.message, data: input.data };

    if (this.count < this.maxEntries) {
      let slot = this.head + this.count;
      if (slot >= this.maxEntries) slot -= this.maxEntries;
      this.ring[slot] = entry;
      this.count += 1;
    } else {
      this.ring[this.head] = entry;
      const nextHead = this.head + 1;
      this.head = nextHead >= this.maxEntries ? 0 : nextHead;
    }

    if (this.listeners.size > 0) {
      for (const listener of this.listeners) {
        listener(entry);
      }
    }
    return entry;
  }

  lastId(): number {
    return this.nextId - 1;
  }

  list(query: LogQuery = {}): LogEntry[] {
    // Walk physical slots with an increment/decrement + wrap check instead of
    // `(head + i) % maxEntries` per entry: ids increase with age order, so the
    // backward scan can stop at `afterId` exactly as before.
    const ring = this.ring;
    const maxEntries = this.maxEntries;
    const count = this.count;
    const afterId = query.afterId ?? 0;
    const level = query.level;
    const source = query.source;
    // Route validation admits non-negative integers; direct callers may pass
    // invalid/non-integer values. Finite limits normalize to non-negative
    // integers, negative/NaN/non-finite limits fail closed (no entries), and
    // +Infinity keeps its "no cap" meaning.
    const rawLimit = query.limit;
    const limit =
      rawLimit === undefined
        ? undefined
        : rawLimit === Number.POSITIVE_INFINITY
          ? rawLimit
          : Number.isFinite(rawLimit)
            ? Math.max(0, Math.trunc(rawLimit))
            : 0;
    if (limit !== undefined) {
      if (limit === 0 || count === 0) return [];
      const reversed: LogEntry[] = [];
      let idx = this.head + count - 1;
      if (idx >= maxEntries) idx -= maxEntries;
      for (let scanned = 0; scanned < count; scanned += 1) {
        const entry = ring[idx];
        idx -= 1;
        if (idx < 0) idx += maxEntries;
        if (!entry) continue;
        if (entry.id <= afterId) break;
        if (
          (level === undefined || entry.level === level) &&
          (source === undefined || entry.source === source)
        ) {
          reversed.push(entry);
          if (reversed.length >= limit) break;
        }
      }
      reversed.reverse();
      return reversed;
    }

    const matched: LogEntry[] = [];
    let idx = this.head;
    for (let i = 0; i < count; i += 1) {
      const entry = ring[idx];
      idx += 1;
      if (idx >= maxEntries) idx = 0;
      if (!entry) continue;
      if (
        entry.id > afterId &&
        (level === undefined || entry.level === level) &&
        (source === undefined || entry.source === source)
      ) {
        matched.push(entry);
      }
    }
    return matched;
  }

  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * Tap `process.stderr.write` in pass-through mode so `@dirijen/protocol` log lines
 * feed `buffer` in real time while still reaching stderr normally.
 */
export function tapStderrLogs(buffer: LogBuffer): () => void {
  const originalWrite = process.stderr.write.bind(process.stderr);
  let remainder = '';
  let detached = false;

  const consumeChunk = (text: string): void => {
    const combined = remainder + text;
    const lines = combined.split(/\r?\n/);
    remainder = lines.pop() ?? '';
    const batchTs = Date.now();
    for (const line of lines) {
      const parsed = parseCoreLogLine(line);
      if (parsed !== null) {
        buffer.push({ source: 'core', ...parsed, ts: batchTs });
      }
    }
  };

  process.stderr.write = ((
    chunk: Uint8Array | string,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ): boolean => {
    const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8';
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding);
    consumeChunk(text);
    if (typeof encodingOrCb === 'function') {
      return originalWrite(chunk, encodingOrCb);
    }
    return originalWrite(chunk, encoding, cb);
  }) as typeof process.stderr.write;

  return () => {
    if (detached) return;
    detached = true;
    process.stderr.write = originalWrite;
  };
}
