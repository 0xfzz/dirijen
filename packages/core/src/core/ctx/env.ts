/** Small capabilities that need no state: command lookup, cancellable sleep, line streams, logging. */
import { access } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import type { CoreCtx, CtxOptions } from '../ctx.ts';

/**
 * Backpressure comes free here: `readline` pauses the underlying stream when
 * the async iterator is not being consumed, so a slow consumer suspends the
 * producer instead of buffering an agent's output unboundedly (ch. 7 §8.7).
 */
export async function* lines(stream: Readable): AsyncIterable<string> {
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) yield line;
  } finally {
    rl.close();
  }
}

const isReachable = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** Resolve a command to a path: as given if it has a slash, else the first match on PATH. */
export async function which(cmd: string): Promise<string | null> {
  if (cmd.includes('/')) return (await isReachable(cmd)) ? cmd : null;
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue;
    const candidate = `${dir}/${cmd}`;
    if (await isReachable(candidate)) return candidate;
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
export function createLogger(opts: CtxOptions): CoreCtx['log'] {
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
