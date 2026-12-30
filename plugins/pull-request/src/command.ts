/**
 * Runs `git` and `gh` through the host process port. Arguments are always an
 * array, so no value is ever interpreted by a shell.
 */

import type { PluginHostPorts } from '@dirijen/web-sdk/server';

export type Command = 'git' | 'gh';

export type CommandResult =
  | { readonly kind: 'exit'; readonly code: number; readonly stdout: string; readonly stderr: string }
  /** The executable is not installed. */
  | { readonly kind: 'missing' }
  | { readonly kind: 'failed'; readonly message: string };

export interface CommandRunner {
  run(command: Command, args: readonly string[], cwd: string, timeoutMs: number): Promise<CommandResult>;
}

const MAX_OUTPUT_BYTES = 1024 * 1024;

/** Nothing may prompt: there is no terminal for the user to answer on. */
const NON_INTERACTIVE_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  LC_ALL: 'C',
} as const;

function outputBuffer(): { push: (chunk: Uint8Array) => void; text: () => string } {
  const chunks: Uint8Array[] = [];
  let size = 0;
  return {
    push(chunk) {
      if (size >= MAX_OUTPUT_BYTES) return;
      chunks.push(chunk.subarray(0, MAX_OUTPUT_BYTES - size));
      size += chunk.length;
    },
    text: () => Buffer.concat(chunks).toString('utf8'),
  };
}

export function createCommandRunner(host: Pick<PluginHostPorts, 'process' | 'scheduler'>): CommandRunner {
  return {
    run(command, args, cwd, timeoutMs) {
      return new Promise((resolve) => {
        const missingOr = (error: Error & { code?: string }): CommandResult =>
          error.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'failed', message: error.message };
        try {
          const child = host.process.spawn(command, args, { cwd, extraEnv: NON_INTERACTIVE_ENV });
          const stdout = outputBuffer();
          const stderr = outputBuffer();
          const timer = host.scheduler.setTimeout(() => {
            child.kill('SIGKILL');
            resolve({ kind: 'failed', message: `${command} did not finish in time` });
          }, timeoutMs);
          const settle = (result: CommandResult): void => {
            timer.cancel();
            resolve(result);
          };
          child.onStdout(stdout.push);
          child.onStderr(stderr.push);
          child.onError((error) => settle(missingOr(error)));
          child.onExit((code) =>
            settle({ kind: 'exit', code: code ?? -1, stdout: stdout.text(), stderr: stderr.text() }),
          );
        } catch (error) {
          resolve(missingOr(error instanceof Error ? error : new Error(String(error))));
        }
      });
    },
  };
}
