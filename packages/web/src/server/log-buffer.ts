/**
 * Bounded in-memory log ring buffer for `@dirijen/web`.
 *
 * Captures `@dirijen/core`'s `[dirijen:<level>]` diagnostic lines written to
 * stderr alongside web-server events so operators and the UI can inspect live
 * server + core logs over HTTP and SSE without modifying `@dirijen/core`.
 */

import type { LogEntry, LogLevel, LogSource } from '@dirijen/web-sdk';

export interface LogQuery {
  afterId?: number | undefined;
  level?: LogLevel | undefined;
  source?: LogSource | undefined;
  limit?: number | undefined;
}

const LOG_PREFIX_RE = /^\[dirijen:(debug|info|warn|error)\]\s+(.*)$/;
const DEFAULT_MAX_ENTRIES = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
  private readonly entries: LogEntry[] = [];
  private readonly listeners = new Set<(entry: LogEntry) => void>();
  private readonly maxEntries: number;
  private nextId = 1;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  push(input: Omit<LogEntry, 'id' | 'ts'> & { ts?: number }): LogEntry {
    const entry: LogEntry = {
      id: this.nextId++,
      ts: input.ts ?? Date.now(),
      level: input.level,
      source: input.source,
      message: input.message,
      ...(input.data === undefined ? {} : { data: input.data }),
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    for (const listener of this.listeners) {
      listener(entry);
    }
    return entry;
  }

  lastId(): number {
    return this.nextId - 1;
  }

  list(query: LogQuery = {}): LogEntry[] {
    const afterId = query.afterId ?? 0;
    const filtered = this.entries.filter(
      (entry) =>
        entry.id > afterId &&
        (query.level === undefined || entry.level === query.level) &&
        (query.source === undefined || entry.source === query.source),
    );
    if (query.limit !== undefined && query.limit >= 0 && filtered.length > query.limit) {
      return filtered.slice(filtered.length - query.limit);
    }
    return filtered;
  }

  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * Tap `process.stderr.write` in pass-through mode so `@dirijen/core` log lines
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
    for (const line of lines) {
      const parsed = parseCoreLogLine(line);
      if (parsed !== null) {
        buffer.push({ source: 'core', ...parsed });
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
