/**
 * Shared contained JS/TS module loader for dynamic BYO harnesses, plugins, and
 * CLI wrappers. Resolves symlinks against the package root and appends a
 * `?rev=<mtime>` cache buster so hot-reloading edited files re-evaluates them.
 */
import { realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Resolve a manifest-declared entry to a real path inside `root`. */
export function resolveContainedEntry(root: string, entry: string): string | null {
  let rootReal: string;
  try {
    rootReal = realpathSync(resolve(root));
  } catch {
    return null;
  }
  const candidate = resolve(rootReal, entry);
  if (!(candidate === rootReal || candidate.startsWith(rootReal + sep))) return null;
  let candidateReal: string;
  try {
    candidateReal = realpathSync(candidate);
  } catch {
    return null;
  }
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep) ? candidateReal : null;
}

/** Import a contained module with `?rev=<mtime>` cache busting. */
export async function importContainedModule<T = Record<string, unknown>>(entryPath: string): Promise<T> {
  let rev = '';
  try {
    const info = statSync(entryPath, { bigint: true });
    rev = `?rev=${info.mtimeNs}-${info.size}`;
  } catch {
    rev = '';
  }
  // Bun strips `?rev=` from `file://` URLs; raw paths preserve the query cache key under Bun
  // while Node ESM requires a `file://` URL.
  const base = 'Bun' in globalThis ? entryPath : pathToFileURL(entryPath).href;
  return (await import(`${base}${rev}`)) as T;
}
