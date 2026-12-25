/**
 * Injectable filesystem capability rules (used by `src/fs.ts` and `ctx/fs.ts`):
 * every write is owner-only and whole-file writes are atomic; error handling
 * for size/list/exists/chmod/exclusive-create lives here so it can be exercised
 * with fake OS ops.
 */
import { dirname } from 'node:path';
import type { FileSystem } from '@dirijen/protocol';

/** Helper methods implemented by the policy layer over low-level filesystem ops. */
export type FsHelperMethodName =
  | 'read'
  | 'write'
  | 'append'
  | 'exists'
  | 'list'
  | 'size'
  | 'remove'
  | 'createExclusive'
  | 'chmodIfExists';

export type FsHelpers = Pick<FileSystem, FsHelperMethodName | 'mkdir'>;

/** Low-level filesystem operations the helper policies delegate to (injectable for tests/models). */
export type FsOps = Omit<FileSystem, FsHelperMethodName> & {
  writeFileAtomic(path: string, data: string): Promise<void>;
};

export function createFsHelpers(ops: FsOps): FsHelpers {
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
    mkdir: async (path, options) => {
      await ops.mkdir(path, { recursive: true, mode: 0o700, ...(options ?? {}) });
      // `mode` is ignored for a directory that already exists; tighten it.
      try {
        await ops.chmod(path, options?.mode ?? 0o700);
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
    remove: async (path) => {
      await ops.rm(path, { force: true });
    },
    createExclusive: async (path, content) => {
      await ops.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        const handle = await ops.open(path, 'wx', 0o600);
        try {
          await handle.writeFile(content, { encoding: 'utf8' });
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

export function createFsFromOps(ops: FsOps): FileSystem {
  const { writeFileAtomic: _writeFileAtomic, ...base } = ops;
  return { ...base, ...createFsHelpers(ops) };
}
