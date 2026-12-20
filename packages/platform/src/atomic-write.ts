/**
 * Owner-only atomic whole-file write: sibling temp file + fsync + rename.
 *
 * Shared by the filesystem capability (`ctx/fs.ts`) and JSON persistence
 * (`json-file.ts`) so both leave either the old file or the new one on crash.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface AtomicWriteOptions {
  readonly mode?: number;
  readonly dirMode?: number;
}

export async function writeFileAtomic(
  path: string,
  data: string,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: opts.dirMode ?? 0o700 });
  // Unique per call: two writes of one file in the same millisecond must not
  // share a temp file.
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(tmp, 'w', opts.mode ?? 0o600);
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
}
