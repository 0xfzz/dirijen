/**
 * CoreCtx — the DI seam (ch. 7 §8.4).
 *
 * All I/O goes through one explicitly-passed object: **no imported singletons,
 * no DI container, no decorators**. Tests pass fakes and run the whole core with
 * no processes and no filesystem — which is what makes fixture replay possible.
 *
 * This is deliberately a plain-object version of an Effect-style `Context.Service` +
 * `Layer`: the same idea (explicit capabilities, swappable, testable) with a
 * plain object instead of an effect system (ch. 7 §8.10).
 */
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { createLogger, lines, sleep, which } from './ctx/env.ts';
import { createFs } from './ctx/fs.ts';
import { spawnChild } from './ctx/process.ts';
import { createProcessInfo } from './ctx/process-info.ts';

/** Runtime-neutral readable byte or text stream accepted by `CoreCtx.lines`. */
export type ByteStream = AsyncIterable<Uint8Array | string>;

/** Supported POSIX termination signals accepted by `Child.kill`. */
export type ProcessSignal = 'SIGTERM' | 'SIGKILL' | 'SIGINT' | 'SIGHUP';

export interface SpawnOpts {
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Defaults to a pipe for stdin/out/err. */
  stdio?: 'pipe' | 'inherit';
  /** ms between SIGTERM and SIGKILL when stopping the tree. Default 2000. */
  killGraceMs?: number;
}

/** A child process, as core sees it. Kept narrow so a fake is easy to write. */
export interface Child {
  readonly pid: number | undefined;
  readonly stdout: ByteStream;
  readonly stderr: ByteStream;
  /** Resolves with the exit code (or -1 on signal). Never rejects. */
  readonly exited: Promise<number>;
  write(data: string): boolean;
  end(): void;
  /** Signal the whole process tree (the child's process group on POSIX). */
  kill(signal?: ProcessSignal): void;
  /**
   * Stop the whole tree: SIGTERM, then SIGKILL after the grace period if anything
   * is still alive. Resolves once the child has exited. Idempotent.
   */
  stop(): Promise<number>;
}

export interface CoreCtx {
  spawn(cmd: string, args: string[], opts: SpawnOpts): Child;
  lines(stream: ByteStream): AsyncIterable<string>;
  fs: {
    read(path: string): Promise<string>;
    write(path: string, data: string): Promise<void>;
    append(path: string, data: string): Promise<void>;
    mkdir(path: string): Promise<void>;
    exists(path: string): Promise<boolean>;
    list(path: string): Promise<string[]>;
    /** Size in bytes, or 0 when missing. */
    size(path: string): Promise<number>;
    /** Stream a file line by line, without loading it whole. */
    readLines(path: string): AsyncIterable<string>;
    remove(path: string): Promise<void>;
    /**
     * Exclusively create `path` with `content`. Returns false if it already
     * exists (no overwrite). The primitive a lock file is built on.
     */
    createExclusive(path: string, content: string): Promise<boolean>;
    /** Set permissions if `path` exists; a missing path is not an error. */
    chmodIfExists(path: string, mode: number): Promise<void>;
  };
  /** Process identity and the in-process lock registry, so lock logic is testable with fakes. */
  process: {
    readonly pid: number;
    readonly platform: string;
    /** True when `pid` names a live process (a process we may not signal still counts). */
    isAlive(pid: number): boolean;
    /** Record that THIS process holds the lock at `path`. */
    claimLock(path: string): void;
    releaseLock(path: string): void;
    holdsLock(path: string): boolean;
  };
  /** The user's home directory, the root of the default state dir. */
  homeDir(): string;
  /** The OS temporary directory, for staged JSON files. */
  tmpDir(): string;
  /** Generate a collision-free identifier (UUID v4). */
  randomId(): string;
  /** Process environment variables, injectable for tests. */
  env(): Record<string, string | undefined>;
  clock: { now(): number };
  log: {
    debug(event: unknown): void;
    info(event: unknown): void;
    warn(event: unknown): void;
    error(event: unknown): void;
  };
  /** Resolve a bare command name to a path, or null. */
  which(cmd: string): Promise<string | null>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Where we are running from — the default workspace. */
  cwd(): string;
}

export interface CtxOptions {
  quiet?: boolean;
  onLog?: (level: string, event: unknown) => void;
  env?: Record<string, string | undefined>;
}

export function createCtx(opts: CtxOptions = {}): CoreCtx {
  const log = createLogger(opts);
  return {
    spawn: (cmd, args, spawnOpts) => spawnChild(cmd, args, spawnOpts, log),
    lines,
    fs: createFs(),
    process: createProcessInfo(),
    homeDir: () => homedir(),
    tmpDir: () => tmpdir(),
    randomId: () => randomUUID(),
    env: () => opts.env ?? process.env,
    clock: { now: () => Date.now() },
    log,
    which,
    sleep,
    cwd: () => process.cwd(),
  };
}
