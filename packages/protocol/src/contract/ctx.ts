/**
 * The injectable I/O context — interfaces and tiny pure helpers only.
 *
 * A wrapper or the runtime receives an `AdapterCtx` (spawn, fs, env, clock,
 * log) and never imports a concrete OS implementation. The concrete binding
 * lives in `@dirijen/platform`; tests pass fakes. This module is pure types:
 * no `node:*` imports, no state.
 */
import type { FileSystem } from './fs.ts';

/** Runtime-neutral readable byte or text stream accepted by `AdapterCtx.lines`. */
export type ByteStream = AsyncIterable<Uint8Array | string>;

/** Supported POSIX termination signals accepted by `Child.kill`. */
export type ProcessSignal = 'SIGTERM' | 'SIGKILL' | 'SIGINT' | 'SIGHUP';

const EMPTY_ENV: Record<string, string> = {};

/**
 * Return a child-process environment with `PWD` aligned to a non-empty `cwd`.
 * An absent or empty `cwd` leaves the environment untouched (including identity).
 */
export function withSyncedPwd(
  env: Record<string, string> | undefined,
  cwd: string | undefined,
): Record<string, string> | undefined;
export function withSyncedPwd(
  env: Record<string, string | undefined> | undefined,
  cwd: string | undefined,
): Record<string, string | undefined> | undefined;
export function withSyncedPwd(
  env: Record<string, string | undefined> | undefined,
  cwd: string | undefined,
): Record<string, string | undefined> | undefined {
  if (cwd === undefined || cwd === '') return env;
  return { ...(env ?? EMPTY_ENV), PWD: cwd };
}

/** Minimal request-init shape for an injectable HTTP fetch capability. */
export interface FetchInit {
  method?: string;
  headers?: Record<string, string> | [string, string][] | Headers;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  redirect?: 'follow' | 'error' | 'manual';
}

/** Minimal response shape returned by an injectable HTTP fetch capability. */
export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  text(): Promise<string>;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Injectable HTTP client used by adapters instead of calling global `fetch`. */
export type FetchLike = (url: string | URL, init?: FetchInit) => Promise<FetchResponse>;

export interface SpawnOpts {
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Defaults to a pipe for stdin/out/err. */
  stdio?: 'pipe' | 'inherit';
  /** ms between SIGTERM and SIGKILL when stopping the tree. Default 2000. */
  killGraceMs?: number;
}

/** A child process, as protocol callers see it. Kept narrow so a fake is easy to write. */
export interface Child {
  readonly pid: number | undefined;
  readonly stdout: ByteStream;
  readonly stderr: ByteStream;
  /** Resolves with the exit code (or -1 on signal). Never rejects. */
  readonly exited: Promise<number>;
  /** Optional underlying spawn failure on error-exit; `exited` stays numeric and non-rejecting. */
  readonly exitError?: (Error & { readonly code?: string }) | undefined;
  write(data: string): boolean;

  drain?(): Promise<void>;
  end(): void;
  /** Signal the whole process tree (the child's process group on POSIX). */
  kill(signal?: ProcessSignal): void;
  /**
   * Stop the whole tree: SIGTERM, then SIGKILL after the grace period if anything
   * is still alive. Resolves once the child has exited. Idempotent.
   */
  stop(): Promise<number>;
}

export interface AdapterCtx {
  spawn(cmd: string, args: string[], opts: SpawnOpts): Child;
  lines(stream: ByteStream): AsyncIterable<string>;
  fs: FileSystem;
  /** Process identity and the in-process lock registry, so lock logic is testable with fakes. */
  process: {
    readonly pid: number;
    readonly platform: string;
    /**
     * True when `pid` names a live process (a process we may not signal still counts).
     * Pass the recorded `startId` to reject a recycled PID.
     */
    isAlive(pid: number, startId?: string): boolean;
    /** Identity of the process holding `pid`, when the OS can report one. */
    startId?(pid: number): string | undefined;
    /** Record that THIS process holds the lock at `path`. */
    claimLock(path: string): void;
    releaseLock(path: string): void;
    holdsLock(path: string): boolean;
  };
  /** The user's home directory. */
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
  /** Where we are running from — the default workspace and `.dirijen` state root. */
  cwd(): string;
  /** Injectable HTTP fetch; adapters use this instead of global `fetch` when present. */
  fetch?: FetchLike;
}

export interface CtxOptions {
  quiet?: boolean;
  onLog?: (level: string, event: unknown) => void;
  env?: Record<string, string | undefined>;
}
