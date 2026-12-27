/**
 * Injectable synchronous filesystem and host-process ports for coordination
 * edge services (workspace leases, catalog files, and broker host discovery).
 *
 * Defaults bind to `@dirijen/platform/fs` / Node globals; tests can pass
 * in-memory fakes without touching the real host filesystem or process table.
 */

import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

export interface CoordinationFsStat {
  readonly isSymbolicLink: boolean;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
}

export interface CoordinationFsPort {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding?: 'utf8'): string;
  /** Read a regular file at most `maxBytes` bytes, rejecting symlinks (O_NOFOLLOW). */
  readFileSafe?(path: string, maxBytes: number): string;
  /** Atomically write a regular file via sibling temp + rename. */
  writeAtomic?(path: string, content: string): void;
  /** Recursively remove a directory (best effort). */
  removeDir?(path: string): void;
  /** List directory entry names; `null` when unreadable or not a directory. */
  readdirSync?(path: string): readonly string[] | null;
  lstatSync?(path: string): CoordinationFsStat | null;
  writeFileSync(
    path: string,
    data: string,
    options?: 'utf8' | { readonly encoding?: 'utf8'; readonly mode?: number },
  ): void;
  mkdirSync(path: string, options?: { readonly recursive?: boolean; readonly mode?: number }): void;
  copyFileSync(source: string, destination: string): void;
  rmSync(path: string, options?: { readonly recursive?: boolean; readonly force?: boolean }): void;
  chmodSync(path: string, mode: number): void;
  renameSync(oldPath: string, newPath: string): void;
  unlinkSync(path: string): void;
  /**
   * Atomically create `path` with owner-only permissions and `contents`.
   * Returns false when the file already exists (O_CREAT|O_EXCL semantics).
   */
  createExclusiveSync?(path: string, contents: string): boolean;
  readJsonFileSync(path: string): unknown;
  writeJsonAtomic(path: string, value: unknown): Promise<void>;
}

export { defaultCoordinationFs } from './io/default-fs.ts';

export interface HostProcessPort {
  readonly platform: NodeJS.Platform;
  readonly pid: number;
  readonly tmpdir: () => string;
  getuid?(): number;
  kill(pid: number, signal?: number | NodeJS.Signals): void;
  randomUUID(): string;
}

const getProcessUid = process.getuid;
const defaultGetuid = getProcessUid !== undefined ? () => getProcessUid() : undefined;

export const defaultHostProcess: HostProcessPort = {
  get platform() {
    return process.platform;
  },
  get pid() {
    return process.pid;
  },
  tmpdir: () => tmpdir(),
  ...(defaultGetuid !== undefined ? { getuid: defaultGetuid } : {}),
  kill: (pid, signal = 0) => {
    process.kill(pid, signal);
  },
  randomUUID: () => randomUUID(),
};
