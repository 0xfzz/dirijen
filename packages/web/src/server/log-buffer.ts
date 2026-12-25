/**
 * Bounded in-memory log ring buffer for `@dirijen/web`.
 *
 * Captures `@dirijen/protocol`'s `[dirijen:<level>]` diagnostic lines written to
 * stderr alongside web-server events so operators and the UI can inspect live
 * server + core logs over HTTP and SSE without modifying `@dirijen/protocol`.
 */

import { isRecord } from '@dirijen/protocol';
import type { LogEntry, LogLevel, LogSource } from '@dirijen/web-sdk';
import { createEventBus } from '@dirijen/web-sdk';

export interface LogQuery {
  afterId?: number | undefined;
  level?: LogLevel | undefined;
  source?: LogSource | undefined;
  limit?: number | undefined;
}

/** Narrow logger port consumed by server services/routes (implemented by `LogBuffer`). */
export interface LogSink {
  push(input: Omit<LogEntry, 'id' | 'ts'> & { ts?: number }): LogEntry;
}

/** Minimal writable stderr shape for the opt-in process/core log tap adapter. */
export interface StderrWritePort {
  write: (
    chunk: Uint8Array | string,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ) => boolean;
}

export interface LogBufferOptions {
  readonly maxEntries?: number;
  /** Clock, injectable for tests/embedded hosts. Defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface StderrLogTapOptions {
  /** Stream to tap; defaults to `process.stderr`. The tap restores it on detach. */
  readonly stderr?: StderrWritePort;
  /** Clock for parsed log timestamps; defaults to `Date.now`. */
  readonly now?: () => number;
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

export class LogBuffer implements LogSink {
  private readonly ring: Array<LogEntry | undefined>;
  private head = 0;
  private count = 0;
  private readonly entryBus = createEventBus<LogEntry>({ dedupe: true });
  private readonly maxEntries: number;
  private readonly now: () => number;
  private nextId = 1;

  constructor(maxEntriesOrOptions: number | LogBufferOptions = DEFAULT_MAX_ENTRIES) {
    const options =
      typeof maxEntriesOrOptions === 'number' ? { maxEntries: maxEntriesOrOptions } : maxEntriesOrOptions;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.now = options.now ?? Date.now;
    this.ring = new Array<LogEntry | undefined>(this.maxEntries);
  }

  push(input: Omit<LogEntry, 'id' | 'ts'> & { ts?: number }): LogEntry {
    const id = this.nextId++;
    const ts = input.ts ?? this.now();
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

    if (this.entryBus.listenerCount() > 0) {
      this.entryBus.publish(entry);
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
    return this.entryBus.subscribe(listener);
  }
}

/**
 * Opt-in adapter that taps a stderr-like write port in pass-through mode so
 * `@dirijen/protocol` log lines feed `buffer` in real time while still reaching
 * stderr normally.
 *
 * Server services never install this implicitly: the CLI entrypoint opts in for
 * the process stream, while embedded hosts/tests can inject a fake `stderr`
 * port or skip the tap entirely.
 */
export function tapStderrLogs(buffer: LogSink, options: StderrLogTapOptions = {}): () => void {
  const stream = options.stderr ?? process.stderr;
  const now = options.now ?? Date.now;
  const originalWrite = stream.write;
  const writeOriginal = originalWrite.bind(stream);
  let remainder = '';
  let detached = false;

  const consumeChunk = (text: string): void => {
    const combined = remainder + text;
    const lines = combined.split(/\r?\n/);
    remainder = lines.pop() ?? '';
    const batchTs = now();
    for (const line of lines) {
      const parsed = parseCoreLogLine(line);
      if (parsed !== null) {
        buffer.push({ source: 'core', ...parsed, ts: batchTs });
      }
    }
  };

  stream.write = ((
    chunk: Uint8Array | string,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ): boolean => {
    const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8';
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString(encoding);
    consumeChunk(text);
    if (typeof encodingOrCb === 'function') {
      return writeOriginal(chunk, encodingOrCb);
    }
    return writeOriginal(chunk, encoding, cb);
  }) as StderrWritePort['write'];

  return () => {
    if (detached) return;
    detached = true;
    stream.write = originalWrite;
  };
}
