/**
 * JSON file helpers shared by hosts and toolkits.
 *
 * Reads go through one parser; writes are owner-only and atomic (temp file +
 * fsync + rename), so a crash leaves either the old file or the new one. All
 * I/O goes through the injected `FileSystem` port (default: `nodeFileSystem`).
 */
import type { FileSystem } from '@dirijen/protocol';
import { writeFileAtomic } from './atomic-write.ts';
import { nodeFileSystem } from './fs.ts';

/**
 * Validates a parsed JSON value into a typed value, or throws when the shape is
 * wrong. Callers that cannot supply a decoder get `unknown` and must narrow it
 * themselves; typed reads always go through a decoder (e.g. a Valibot parse).
 */
export type JsonDecoder<T> = (value: unknown) => T;

/** Parse JSON text with one error path. Returns raw `unknown` unless decoded. */
export function parseJsonText(text: string): unknown;
export function parseJsonText<T>(text: string, decode: JsonDecoder<T>): T;
export function parseJsonText<T>(text: string, decode?: JsonDecoder<T>): unknown {
  const parsed: unknown = JSON.parse(text);
  return decode === undefined ? parsed : decode(parsed);
}

/** Structural slice of `AdapterCtx.fs` needed to read JSON through an injectable source. */
export interface JsonTextSource {
  read(path: string): Promise<string>;
}

/** Read and parse JSON through an injectable text source (e.g. `AdapterCtx.fs`). */
export async function readJsonFrom(source: JsonTextSource, path: string): Promise<unknown>;
export async function readJsonFrom<T>(
  source: JsonTextSource,
  path: string,
  decode: JsonDecoder<T>,
): Promise<T>;
export async function readJsonFrom<T>(
  source: JsonTextSource,
  path: string,
  decode?: JsonDecoder<T>,
): Promise<unknown> {
  const text = await source.read(path);
  return decode === undefined ? parseJsonText(text) : parseJsonText(text, decode);
}

/** Read and parse JSON from `path`. Throws when missing or malformed. */
export async function readJsonFile(
  path: string,
  decode?: undefined,
  fs?: Pick<FileSystem, 'readFile'>,
): Promise<unknown>;
export async function readJsonFile<T>(
  path: string,
  decode: JsonDecoder<T>,
  fs?: Pick<FileSystem, 'readFile'>,
): Promise<T>;
export async function readJsonFile<T>(
  path: string,
  decode?: JsonDecoder<T>,
  fs: Pick<FileSystem, 'readFile'> = nodeFileSystem,
): Promise<unknown> {
  const text = await fs.readFile(path, 'utf8');
  return decode === undefined ? parseJsonText(text) : parseJsonText(text, decode);
}

/** Synchronous variant for synchronous metadata lookups; still throws on bad JSON. */
export function readJsonFileSync(
  path: string,
  decode?: undefined,
  fs?: Pick<FileSystem, 'readFileSync'>,
): unknown;
export function readJsonFileSync<T>(
  path: string,
  decode: JsonDecoder<T>,
  fs?: Pick<FileSystem, 'readFileSync'>,
): T;
export function readJsonFileSync<T>(
  path: string,
  decode?: JsonDecoder<T>,
  fs: Pick<FileSystem, 'readFileSync'> = nodeFileSystem,
): unknown {
  const text = fs.readFileSync(path, 'utf8');
  return decode === undefined ? parseJsonText(text) : parseJsonText(text, decode);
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
  fs: Pick<FileSystem, 'mkdir' | 'open' | 'rename' | 'rm'> = nodeFileSystem,
): Promise<void> {
  const text = `${JSON.stringify(value, null, opts.indent ?? 2)}${opts.newline === false ? '' : '\n'}`;
  await writeFileAtomic(path, text, { mode: opts.mode ?? 0o600 }, fs);
}
