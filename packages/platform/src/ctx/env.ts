/** Small capabilities that need no state: command lookup, cancellable sleep, line streams, logging. */
import { access } from 'node:fs/promises';
import type { AdapterCtx, ByteStream, CtxOptions } from '@dirijen/protocol';
import { LineSplitter } from './line-splitter.ts';

/**
 * Decode a `ByteStream` lazily into lines (`\n`, `\r\n`, or `\r`).
 * Backpressure is preserved because `for await` only pulls the next chunk from
 * `stream` once the consumer requests the next line (ch. 7 §8.7).
 */
export async function* lines(stream: ByteStream): AsyncIterable<string> {
  const decoder = new TextDecoder('utf-8');
  const splitter = new LineSplitter();

  for await (const chunk of stream) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    yield* splitter.push(text);
  }
  const tail = decoder.decode();
  if (tail) yield* splitter.push(tail);
  yield* splitter.flush();
}

const isReachable = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** Resolve a command to a path: as given if it has a slash, else the first match on PATH. */
export async function which(cmd: string): Promise<string | null> {
  if (cmd.includes('/') || cmd.includes('\\')) return (await isReachable(cmd)) ? cmd : null;
  const pathEnv = process.env['PATH'] ?? '';
  if (pathEnv === '') return null;
  return Bun.which(cmd, { PATH: pathEnv });
}

export { sleep } from '../sleep.ts';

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
