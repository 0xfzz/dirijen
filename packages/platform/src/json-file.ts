/**
 * JSON file helpers shared by hosts and toolkits.
 *
 * Reads go through one parser; writes are owner-only and atomic (temp file +
 * fsync + rename), so a crash leaves either the old file or the new one.
 */
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './atomic-write.ts';

/** Parse JSON text with one error path. */
export function parseJsonText<T = unknown>(text: string): T {
  return JSON.parse(text) as T;
}

/** Structural slice of `AdapterCtx.fs` needed to read JSON through an injectable source. */
export interface JsonTextSource {
  read(path: string): Promise<string>;
}

/** Read and parse JSON through an injectable text source (e.g. `AdapterCtx.fs`). */
export async function readJsonFrom<T = unknown>(source: JsonTextSource, path: string): Promise<T> {
  return parseJsonText<T>(await source.read(path));
}

/** Read and parse JSON from `path`. Throws when missing or malformed. */
export async function readJsonFile<T = unknown>(path: string): Promise<T> {
  return parseJsonText<T>(await readFile(path, 'utf8'));
}

/** Synchronous variant for synchronous metadata lookups; still throws on bad JSON. */
export function readJsonFileSync<T = unknown>(path: string): T {
  return parseJsonText<T>(readFileSync(path, 'utf8'));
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
  const text = `${JSON.stringify(value, null, opts.indent ?? 2)}${opts.newline === false ? '' : '\n'}`;
  await writeFileAtomic(path, text, { mode: opts.mode ?? 0o600 });
}
