/**
 * Injectable filesystem capability rules (sourced by `ctx/fs.ts`): every write
 * is owner-only and whole-file writes are atomic via `writeFileAtomic`; error
 * handling for size/list/exists/chmod/exclusive-create lives here so it can be
 * exercised with fake OS ops.
 */
import { dirname } from 'node:path';
import type { AdapterCtx } from '@dirijen/protocol';

/** OS primitives the filesystem capability delegates to (injectable for tests/models). */
export interface FsOps {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFileAtomic(path: string, data: string): Promise<void>;
  appendFile(path: string, data: string, opts: { encoding: 'utf8'; mode: number }): Promise<void>;
  mkdir(path: string, opts: { recursive: true; mode: number }): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  stat(path: string): Promise<{ size: number }>;
  rm(path: string, opts: { force: true }): Promise<void>;
  open(
    path: string,
    flags: 'wx',
    mode: number,
  ): Promise<{ writeFile(data: string, encoding: 'utf8'): Promise<void>; close(): Promise<void> }>;
  access(path: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
  readLines(path: string): AsyncIterable<string>;
}

export function createFsFromOps(ops: FsOps): AdapterCtx['fs'] {
  return {
    read: (path) => ops.readFile(path, 'utf8'),
    // Atomic: write a sibling temp file, fsync, then rename over the target.
    // A crash leaves either the old file or the new one, never a torn mix.
    // Owner-only (0600): state holds prompts, code and possibly secrets.
    write: async (path, data) => {
      await ops.writeFileAtomic(path, data);
    },
    append: async (path, data) => {
      await ops.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await ops.appendFile(path, data, { encoding: 'utf8', mode: 0o600 });
    },
    mkdir: async (path) => {
      await ops.mkdir(path, { recursive: true, mode: 0o700 });
      // `mode` is ignored for a directory that already exists; tighten it.
      try {
        await ops.chmod(path, 0o700);
      } catch {
        /* ignore on read-only or foreign-owned directories */
      }
    },
    chmodIfExists: async (path, mode) => {
      try {
        await ops.stat(path);
        await ops.chmod(path, mode);
      } catch {
        /* absent (e.g. -wal/-shm cleaned after checkpoint) */
      }
    },
    size: async (path) => {
      try {
        return (await ops.stat(path)).size;
      } catch {
        return 0;
      }
    },
    readLines: async function* (path) {
      yield* ops.readLines(path);
    },
    remove: async (path) => {
      await ops.rm(path, { force: true });
    },
    createExclusive: async (path, content) => {
      await ops.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        const handle = await ops.open(path, 'wx', 0o600);
        try {
          await handle.writeFile(content, 'utf8');
        } finally {
          await handle.close();
        }
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw error;
      }
    },
    exists: async (path) => {
      try {
        await ops.access(path);
        return true;
      } catch {
        return false;
      }
    },
    list: async (path) => {
      try {
        return await ops.readdir(path);
      } catch {
        return [];
      }
    },
  };
}
