/** Small capabilities that need no state: command lookup, cancellable sleep, line streams, logging. */
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { AdapterCtx, ByteStream, CtxOptions } from '@dirijen/protocol';

/**
 * Decode a `ByteStream` lazily into lines (`\n`, `\r\n`, or `\r`).
 * Backpressure is preserved because `for await` only pulls the next chunk from
 * `stream` once the consumer requests the next line (ch. 7 §8.7).
 */
export async function* lines(stream: ByteStream): AsyncIterable<string> {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let skipLeadingLf = false;

  const pushText = function* (text: string): Generator<string> {
    if (!text) return;
    let start = 0;
    if (skipLeadingLf) {
      skipLeadingLf = false;
      if (text[0] === '\n') start = 1;
    }
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '\n' || ch === '\r') {
        yield buffer + text.slice(start, i);
        buffer = '';
        if (ch === '\r') {
          if (i + 1 < text.length) {
            if (text[i + 1] === '\n') i += 1;
          } else {
            skipLeadingLf = true;
          }
        }
        start = i + 1;
      }
    }
    if (start < text.length) {
      buffer += text.slice(start);
    }
  };

  for await (const chunk of stream) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    yield* pushText(text);
  }
  const tail = decoder.decode();
  if (tail) yield* pushText(tail);
  if (buffer.length > 0) yield buffer;
}

const isReachable = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const isExecutable = (path: string): Promise<boolean> =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  );

/** Resolve a command to a path: as given if it has a slash, else the first match on PATH. */
export async function which(cmd: string): Promise<string | null> {
  if (cmd.includes('/') || cmd.includes('\\')) return (await isReachable(cmd)) ? cmd : null;
  const pathEnv = process.env['PATH'] ?? '';
  if (pathEnv === '') return null;
  const bunWhich = (
    globalThis as { Bun?: { which?: (bin: string, opts?: { PATH?: string }) => string | null } }
  ).Bun?.which;
  if (typeof bunWhich === 'function') {
    return bunWhich(cmd, { PATH: pathEnv });
  }
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, cmd);
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Resolve after `ms`, or reject with the signal's reason if aborted first. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** A logger that writes JSON lines to stderr, unless a sink is injected or it is silenced. */
export function createLogger(opts: CtxOptions): AdapterCtx['log'] {
  const emit = (level: string, event: unknown): void => {
    if (opts.onLog) {
      opts.onLog(level, event);
      return;
    }
    if (opts.quiet) return;
    const line = typeof event === 'string' ? event : JSON.stringify(event);
    process.stderr.write(`[dirijen:${level}] ${line}\n`);
  };
  return {
    debug: (e) => emit('debug', e),
    info: (e) => emit('info', e),
    warn: (e) => emit('warn', e),
    error: (e) => emit('error', e),
  };
}
