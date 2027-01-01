/**
 * Git over the shared platform runner, as typed Effects and as the workspace's
 * own command port.
 *
 * Repository hooks are off unless a call asks for them: hooks can live in tracked
 * files, so an incidental checkout or ref update must not execute them.
 */
import {
  createCliGitRunner,
  DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  type GitRunner,
} from '@dirijen/platform';
import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import {
  GitOutputExceededError,
  type GitRunFailure,
  GitSpawnError,
  GitTimeoutError,
  gitFailureToCoordError,
} from '../errors/index.ts';

export interface GitRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

interface GitCallOptions {
  readonly input?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /** Let the repository's configured hooks run for this command. */
  readonly hooks?: boolean;
}

export type WorkspaceGit = (
  cwd: string,
  args: readonly string[],
  options?: GitCallOptions,
) => Promise<GitRunResult>;

export interface GitDefaults {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

const NO_HOOKS_ARGS = ['-c', 'core.hooksPath=/dev/null'] as const;

/** The git subcommand, skipping leading `-c key=value` and `--flag` options. */
function subcommand(args: readonly string[]): string {
  return args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c') ?? '';
}

function runGitEffectWithRunner(
  runner: GitRunner,
  defaults: GitDefaults,
  cwd: string,
  args: readonly string[],
  opts: GitCallOptions & { readonly prefixArgs?: readonly string[] } = {},
): Effect.Effect<GitRunResult, GitRunFailure> {
  const command = subcommand(args);
  const timeoutMs = resolveTimeoutMs(opts.timeoutMs, defaults.timeoutMs);
  const limitBytes = opts.maxOutputBytes ?? defaults.maxOutputBytes;
  return Effect.tryPromise({
    try: async () => {
      const result = await runner.exec(cwd, args, {
        timeoutMs,
        maxBytes: limitBytes,
        ...(opts.input !== undefined ? { input: opts.input } : {}),
        ...(opts.prefixArgs !== undefined ? { prefixArgs: opts.prefixArgs } : {}),
      });
      if (result.ok) {
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
      }
      if (result.code === 'timeout') throw new GitTimeoutError({ command, timeoutMs });
      if (result.code === 'cap') throw new GitOutputExceededError({ limitBytes });
      throw new GitSpawnError({ command, cause: new Error(result.message) });
    },
    catch: (error) =>
      error instanceof GitTimeoutError ||
      error instanceof GitOutputExceededError ||
      error instanceof GitSpawnError
        ? error
        : new GitSpawnError({ command, cause: error }),
  });
}

const PLATFORM_GIT_DEFAULTS = {
  timeoutMs: DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  maxOutputBytes: DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
} as const;

const DEFAULT_GIT_RUNNER: GitRunner = createCliGitRunner({
  timeoutMs: PLATFORM_GIT_DEFAULTS.timeoutMs,
  maxBytes: PLATFORM_GIT_DEFAULTS.maxOutputBytes,
});

/** Run one git command through the shared platform port as a typed Effect. */
export function runGitEffect(
  cwd: string,
  args: readonly string[],
  opts?: { readonly input?: string; readonly timeoutMs?: number; readonly maxOutputBytes?: number },
): Effect.Effect<GitRunResult, GitRunFailure> {
  return runGitEffectWithRunner(DEFAULT_GIT_RUNNER, PLATFORM_GIT_DEFAULTS, cwd, args, opts);
}

export function createWorkspaceGit(runner: GitRunner, defaults: GitDefaults): WorkspaceGit {
  return async (cwd, args, options = {}) => {
    const exit = await Effect.runPromiseExit(
      runGitEffectWithRunner(runner, defaults, cwd, args, {
        ...options,
        ...(options.hooks === true ? {} : { prefixArgs: NO_HOOKS_ARGS }),
      }),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    const expected = Cause.findErrorOption(exit.cause);
    if (Option.isSome(expected)) throw gitFailureToCoordError(expected.value);
    throw Cause.squash(exit.cause);
  };
}

/** What a failed command said, preferring its error stream. */
export function gitMessage(result: GitRunResult): string {
  return result.stderr.trim() || result.stdout.trim();
}

/** Split `-z` output. */
export function nulList(stdout: string): string[] {
  return stdout.split('\0').filter((entry) => entry !== '');
}
