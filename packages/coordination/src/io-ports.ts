/**
 * Injectable synchronous filesystem and host-process ports for coordination
 * edge services (workspace leases, catalog files, and broker host discovery).
 *
 * Defaults bind to `@dirijen/platform/fs` / Node globals; tests can pass
 * in-memory fakes without touching the real host filesystem or process table.
 */

import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { readJsonFileSync, writeJsonAtomic } from '@dirijen/platform';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from '@dirijen/platform/fs';

export interface CoordinationFsPort {
  existsSync(path: string): boolean;
  readFileSync(path: string, encoding?: 'utf8'): string;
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

function parentDirectory(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '');
  const separator = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (separator < 0) return '.';
  if (separator === 0) return normalized.slice(0, 1);
  const prefix = normalized.slice(0, separator);
  return /^[A-Za-z]:$/.test(prefix) ? `${prefix}\\` : prefix;
}

export const defaultCoordinationFs: CoordinationFsPort = {
  existsSync: (path) => existsSync(path),
  readFileSync: (path, encoding = 'utf8') => readFileSync(path, encoding),
  writeFileSync: (path, data, options) => {
    if (typeof options === 'string' || options === undefined) {
      writeFileSync(path, data, 'utf8');
    } else {
      writeFileSync(path, data, {
        encoding: 'utf8',
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
      });
    }
  },
  mkdirSync: (path, options) =>
    mkdirSync(path, {
      recursive: options?.recursive ?? false,
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    }),
  copyFileSync: (source, destination) => copyFileSync(source, destination),
  rmSync: (path, options) =>
    rmSync(path, {
      recursive: options?.recursive ?? false,
      force: options?.force ?? false,
    }),
  chmodSync: (path, mode) => chmodSync(path, mode),
  renameSync: (oldPath, newPath) => renameSync(oldPath, newPath),
  unlinkSync: (path) => unlinkSync(path),
  createExclusiveSync: (path, contents) => {
    mkdirSync(parentDirectory(path), { recursive: true, mode: 0o700 });
    const options = { encoding: 'utf8' as const, mode: 0o600, flag: 'wx' as const };
    try {
      writeFileSync(path, contents, options);
      return true;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
        return false;
      }
      throw error;
    }
  },
  readJsonFileSync: (path) => readJsonFileSync(path),
  writeJsonAtomic: (path, value) => writeJsonAtomic(path, value),
};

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
