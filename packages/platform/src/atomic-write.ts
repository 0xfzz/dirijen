/**
 * Owner-only atomic whole-file write: sibling temp file + fsync + rename.
 *
 * Shared by the filesystem binding (`fs.ts`) and JSON persistence
 * (`json-file.ts`) so both leave either the old file or the new one on crash.
 * All filesystem I/O goes through the injected port.
 */
import { dirname } from 'node:path';
import type { FileSystem } from '@dirijen/protocol';

export interface AtomicWriteOptions {
  readonly mode?: number;
  readonly dirMode?: number;
}

/** Filesystem operations required by the atomic-write sequence. */
export type AtomicWriteFs = Pick<FileSystem, 'mkdir' | 'open' | 'rename' | 'rm'>;

export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  opts: AtomicWriteOptions,
  target: AtomicWriteFs,
): Promise<void> {
  await target.mkdir(dirname(path), { recursive: true, mode: opts.dirMode ?? 0o700 });
  // Unique per call: two writes of one file in the same millisecond must not
  // share a temp file.
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const handle = await target.open(tmp, 'w', opts.mode ?? 0o600);
    try {
      await handle.writeFile(data, { encoding: 'utf8' });
      await handle.sync();
    } finally {
      await handle.close();
    }
    await target.rename(tmp, path);
  } catch (error) {
    // Only this call's unique sibling temp is removable. The prior target may
    // be the sole committed copy, and a successful rename must never reach here.
    await target.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}
