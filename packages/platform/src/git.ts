/**
 * Shared subprocess adapter for executing `git` commands with bounded output,
 * timeouts, and non-interactive environment defaults.
 *
 * Implemented behind `GitRunner` so hosts (`@dirijen/web`, `@dirijen/coordination`)
 * share one hardened process runner instead of duplicating spawn/timeout/cap wiring.
 */

import { spawn } from 'node:child_process';

export const GIT_DEFAULT_TIMEOUT_MS = 4000;
export const GIT_DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export interface GitExecOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxBytes?: number | undefined;
  /**
   * Prefix arguments injected before `-C <cwd>` (e.g. repository config
   * overrides such as `['-c', 'core.fsmonitor=false']`).
   */
  readonly prefixArgs?: readonly string[] | undefined;
  /**
   * When `'truncate'`, stops buffering beyond `maxBytes + 1` and resolves
   * `ok: true` with `truncated: true`. When `'error'` (default), aborts with
   * `code: 'cap'` once `maxBytes` is exceeded.
   */
  readonly overflow?: 'error' | 'truncate' | undefined;
  /** Text piped to the child's stdin. */
  readonly input?: string | undefined;
}

export type GitExecResult =
  | {
      readonly ok: true;
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
    }
  | {
      readonly ok: false;
      readonly code: 'timeout' | 'cap' | 'spawn-error';
      readonly message: string;
    };

export interface GitRunner {
  exec(cwd: string | undefined, args: readonly string[], opts?: GitExecOptions): Promise<GitExecResult>;
}

/**
 * Create the production CLI `GitRunner` adapter backed by `spawn('git', ...)`.
 */
export function createCliGitRunner(defaults?: {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly spawnFn?: typeof spawn;
}): GitRunner {
  const defaultTimeoutMs = defaults?.timeoutMs ?? GIT_DEFAULT_TIMEOUT_MS;
  const defaultMaxBytes = defaults?.maxBytes ?? GIT_DEFAULT_MAX_BYTES;
  const spawnImpl = defaults?.spawnFn ?? spawn;

  return {
    exec(cwd: string | undefined, args: readonly string[], opts?: GitExecOptions): Promise<GitExecResult> {
      const timeoutMs = opts?.timeoutMs ?? defaultTimeoutMs;
      const maxBytes = opts?.maxBytes ?? defaultMaxBytes;
      const overflow = opts?.overflow ?? 'error';
      const fullArgs = [
        ...(opts?.prefixArgs ?? []),
        ...(cwd !== undefined && cwd !== '' ? ['-C', cwd] : []),
        ...args,
      ];

      return new Promise((resolvePromise) => {
        const abort = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
        let child: ReturnType<typeof spawn>;
        try {
          child = spawnImpl('git', fullArgs, {
            cwd: cwd !== undefined && cwd !== '' ? cwd : undefined,
            env: {
              ...process.env,
              GIT_OPTIONAL_LOCKS: '0',
              GIT_TERMINAL_PROMPT: '0',
              LC_ALL: 'C',
            },
            stdio: ['pipe', 'pipe', 'pipe'],
            ...(abort !== undefined ? { signal: abort } : {}),
          });
        } catch {
          resolvePromise({ ok: false, code: 'spawn-error', message: 'git could not be started' });
          return;
        }

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;
        let truncated = false;

        const finish = (result: GitExecResult): void => {
          if (settled) return;
          settled = true;
          abort?.removeEventListener('abort', onTimeout);
          resolvePromise(result);
        };

        const killChild = (): void => {
          try {
            child.kill('SIGTERM');
          } catch {
            // Child already exited.
          }
        };

        const onTimeout = (): void => {
          killChild();
          finish({ ok: false, code: 'timeout', message: `git timed out after ${timeoutMs}ms` });
        };
        abort?.addEventListener('abort', onTimeout, { once: true });
        if (abort?.aborted === true) onTimeout();

        child.stdout?.on('data', (chunk: Buffer) => {
          if (settled) return;
          if (overflow === 'truncate') {
            const cap = maxBytes + 1;
            const remaining = cap - stdoutBytes;
            if (remaining > 0) {
              const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
              stdoutChunks.push(slice);
              stdoutBytes += slice.length;
            }
            if (stdoutBytes >= cap && !truncated) {
              truncated = true;
              killChild();
              finish({
                ok: true,
                exitCode: 0,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: Buffer.concat(stderrChunks).toString('utf8'),
                truncated: true,
              });
            }
            return;
          }

          stdoutBytes += chunk.length;
          if (stdoutBytes > maxBytes) {
            killChild();
            finish({ ok: false, code: 'cap', message: 'git output exceeded size limit' });
            return;
          }
          stdoutChunks.push(chunk);
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          if (settled) return;
          const remaining = 64 * 1024 - stderrBytes;
          if (remaining > 0) {
            const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
            stderrChunks.push(slice);
            stderrBytes += slice.length;
          }
        });

        child.on('error', () => {
          finish({ ok: false, code: 'spawn-error', message: 'git failed to start' });
        });

        child.on('close', (code) => {
          finish({
            ok: true,
            exitCode: code ?? 1,
            stdout: Buffer.concat(stdoutChunks).toString('utf8'),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
            truncated,
          });
        });

        child.stdin?.on('error', () => undefined);
        if (opts?.input !== undefined) child.stdin?.write(opts.input);
        child.stdin?.end();
      });
    },
  };
}

export const defaultGitRunner: GitRunner = createCliGitRunner();
