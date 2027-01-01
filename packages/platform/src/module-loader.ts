/**
 * Shared contained JS/TS module loader for dynamic BYO harnesses, plugins, and
 * CLI wrappers. Resolves symlinks against the package root and appends a
 * `?rev=<mtime>` cache buster so hot-reloading edited files re-evaluates them.
 */
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { embeddedModule } from './embedded.ts';
import { nodeFileSystem } from './fs.ts';

/** Structural filesystem slice needed by the synchronous containment checks. */
export interface ModuleLoaderFs {
  realpathSync(path: string): string;
  statSync(
    path: string,
    options: { readonly bigint: true },
  ): { readonly mtimeNs?: bigint; readonly size: number | bigint };
}

/** Resolve a manifest-declared entry to a real path inside `root`. */
export function resolveContainedEntry(
  root: string,
  entry: string,
  fs: ModuleLoaderFs = nodeFileSystem,
): string | null {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(resolve(root));
  } catch {
    return null;
  }
  const candidate = resolve(rootReal, entry);
  if (!(candidate === rootReal || candidate.startsWith(rootReal + sep))) return null;
  let candidateReal: string;
  try {
    candidateReal = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep) ? candidateReal : null;
}

/** Import a contained module with `?rev=<mtime>` cache busting. */
export async function importContainedModule<T = Record<string, unknown>>(
  entryPath: string,
  fs: ModuleLoaderFs = nodeFileSystem,
): Promise<T> {
  let rev = '';
  let modifiedMs = Number.POSITIVE_INFINITY;
  try {
    const info = fs.statSync(entryPath, { bigint: true });
    rev = `?rev=${info.mtimeNs}-${info.size}`;
    if (info.mtimeNs !== undefined) modifiedMs = Number(info.mtimeNs / 1_000_000n);
  } catch {
    rev = '';
  }
  const compiled = embeddedModule(entryPath, modifiedMs);
  if (compiled !== undefined) return (await compiled()) as T;
  // Bun strips `?rev=` from `file://` URLs; raw paths preserve the query cache key under Bun
  // while Node ESM requires a `file://` URL.
  const base = 'Bun' in globalThis ? entryPath : pathToFileURL(entryPath).href;
  return (await import(`${base}${rev}`)) as T;
}
