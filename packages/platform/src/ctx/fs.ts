/**
 * The filesystem capability.
 *
 * Every write is owner-only (state holds prompts, code and possibly secrets) and
 * whole-file writes are atomic, so a crash leaves the old file or the new one.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  access,
  appendFile,
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import type { AdapterCtx } from '@dirijen/protocol';

export function createFs(): AdapterCtx['fs'] {
  return {
    read: (path) => readFile(path, 'utf8'),
    // Atomic: write a sibling temp file, fsync, then rename over the target.
    // A crash leaves either the old file or the new one, never a torn mix.
    // Owner-only (0600): state holds prompts, code and possibly secrets.
    write: async (path, data) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      // Unique per call: two writes of one file in the same millisecond (a
      // debounced flush racing close()) must not share a temp file.
      const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      const handle = await open(tmp, 'w', 0o600);
      try {
        await handle.writeFile(data, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await rename(tmp, path);
      } catch (error) {
        await rm(tmp, { force: true });
        throw error;
      }
    },
    append: async (path, data) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await appendFile(path, data, { encoding: 'utf8', mode: 0o600 });
    },
    mkdir: async (path) => {
      await mkdir(path, { recursive: true, mode: 0o700 });
      // `mode` is ignored for a directory that already exists; tighten it.
      try {
        await chmod(path, 0o700);
      } catch {
        /* ignore on read-only or foreign-owned directories */
      }
    },
    chmodIfExists: async (path, mode) => {
      try {
        await stat(path);
        await chmod(path, mode);
      } catch {
        /* absent (e.g. -wal/-shm cleaned after checkpoint) */
      }
    },
    size: async (path) => {
      try {
        return (await stat(path)).size;
      } catch {
        return 0;
      }
    },
    readLines: async function* (path) {
      const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity });
      try {
        for await (const line of rl) yield line;
      } finally {
        rl.close();
      }
    },
    remove: async (path) => {
      await rm(path, { force: true });
    },
    createExclusive: async (path, content) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      try {
        const handle = await open(path, 'wx', 0o600);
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
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    list: async (path) => {
      try {
        return await readdir(path);
      } catch {
        return [];
      }
    },
  };
}
