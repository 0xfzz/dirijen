/**
 * JSON file helpers shared by hosts and toolkits.
 *
 * Reads go through one parser; writes are owner-only and atomic (temp file +
 * fsync + rename), so a crash leaves either the old file or the new one.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Read and parse JSON from `path`. Throws when missing or malformed. */
export async function readJsonFile<T = unknown>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

export interface WriteJsonAtomicOptions {
  readonly mode?: number;
  readonly indent?: number;
  readonly newline?: boolean;
}

/** Serialize `value` as JSON and atomically replace `path`. */
export async function writeJsonAtomic(
  path: string,
  value: unknown,
  opts: WriteJsonAtomicOptions = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const text = `${JSON.stringify(value, null, opts.indent ?? 2)}${opts.newline === false ? '' : '\n'}`;
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(tmp, 'w', opts.mode ?? 0o600);
  try {
    await handle.writeFile(text, 'utf8');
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
