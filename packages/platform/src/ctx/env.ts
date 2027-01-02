/** Small capabilities that need no state: command lookup, cancellable sleep, line streams, logging. */
import { delimiter, extname, join } from 'node:path';
import type { AdapterCtx, ByteStream, CtxOptions, FileSystem } from '@dirijen/protocol';
import { nodeFileSystem } from '../fs.ts';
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

const isReachable = (fs: Pick<FileSystem, 'access'>, path: string): Promise<boolean> =>
  fs.access(path).then(
    () => true,
    () => false,
  );

/**
 * File names to try for `cmd`. Windows runs `node.exe` for `node`, so `PATHEXT`
 * comes before the bare name, which there is often a shell script beside it.
 */
function commandNames(
  cmd: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): readonly string[] {
  if (platform !== 'win32') return [cmd];
  const extensions = (env['PATHEXT'] || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean);
  const named = extensions.map((extension) => `${cmd}${extension}`);
  return extensions.includes(extname(cmd).toLowerCase()) ? [cmd, ...named] : [...named, cmd];
}

/**
 * Resolve a command to a path: as given if it has a slash, else the first match
 * on `env.PATH`. Uses the injected filesystem port and honors injected env.
 */
export async function which(
  cmd: string,
  env: Record<string, string | undefined> = process.env,
  fs: Pick<FileSystem, 'access'> = nodeFileSystem,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (cmd.includes('/') || cmd.includes('\\')) {
    return (await isReachable(fs, cmd)) ? cmd : null;
  }
  const pathEnv = env['PATH'] ?? '';
  if (pathEnv === '') return null;
  const names = commandNames(cmd, env, platform);
  for (const dir of pathEnv.split(delimiter)) {
    if (dir === '') continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (await isReachable(fs, candidate)) return candidate;
    }
  }
  return null;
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
