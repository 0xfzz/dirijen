/**
 * Run one operator-approved shell command to completion, in its own process group,
 * with a deadline and a bounded record of its output.
 */
import type { ByteStream } from '@dirijen/protocol';
import { spawnChild } from './ctx/process.ts';

const DEFAULT_OUTPUT_TAIL_BYTES = 8 * 1024;
const ignore = (): undefined => undefined;

export interface ShellCommandOptions {
  readonly cwd: string;
  /** The whole environment of the command. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly outputTailBytes?: number;
}

export interface ShellCommandResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  /** The end of stdout and stderr, interleaved as they arrived. */
  readonly output: string;
}

export async function runShellCommand(
  command: string,
  options: ShellCommandOptions,
): Promise<ShellCommandResult> {
  const [shell, args] =
    process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', command]] : ['/bin/sh', ['-c', command]];
  const child = spawnChild(
    shell,
    args,
    { cwd: options.cwd },
    { debug: ignore, info: ignore, warn: ignore, error: ignore },
    process,
    { ...options.env },
  );
  child.end();
  const limit = options.outputTailBytes ?? DEFAULT_OUTPUT_TAIL_BYTES;
  let output = '';
  const collect = async (stream: ByteStream): Promise<void> => {
    for await (const chunk of stream)
      output = `${output}${Buffer.from(chunk).toString('utf8')}`.slice(-limit);
  };
  const drained = Promise.all([collect(child.stdout), collect(child.stderr)]);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void child.stop();
  }, options.timeoutMs);
  try {
    const exitCode = await child.exited;
    await drained;
    return { exitCode, timedOut, output };
  } finally {
    clearTimeout(timer);
  }
}
