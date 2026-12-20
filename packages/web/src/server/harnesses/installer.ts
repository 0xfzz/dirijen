/**
 * Harness install-source classification and package-root resolution.
 */

import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { HttpError } from '@dirijen/web-sdk/server';

export type InstallTarget =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'package'; readonly specifier: string };

/** Classify an install source, strictly honouring an explicit `kind` when provided. */
export async function classifyInstallSource(
  raw: string,
  cwd: string,
  explicitKind?: 'path' | 'package',
  fs: FileSystem = nodeFileSystem,
): Promise<InstallTarget> {
  const trimmed = raw.trim();
  if (trimmed === '') throw new HttpError(400, 'INVALID_BODY', 'source is required');
  if (trimmed.includes('\0')) throw new HttpError(400, 'INVALID_BODY', 'source contains a NUL byte');

  if (explicitKind === 'package') {
    return { kind: 'package', specifier: trimmed };
  }

  const candidate = resolve(cwd, trimmed);
  const info = await fs.stat(candidate).catch(() => null);
  if (explicitKind === 'path') {
    if (info === null) {
      throw new HttpError(400, 'INVALID_BODY', `local harness path '${trimmed}' does not exist`);
    }
    return { kind: 'path', path: candidate };
  }

  if (info !== null) return { kind: 'path', path: candidate };
  return { kind: 'package', specifier: trimmed };
}

/** Where a package specifier actually lives on disk, for manifest + icon reads. */
export async function packageRootOf(
  specifier: string,
  cwd: string,
  fs: FileSystem = nodeFileSystem,
): Promise<string | null> {
  const require = createRequire(join(cwd, 'noop.js'));
  let entry: string;
  try {
    entry = require.resolve(specifier);
  } catch {
    try {
      entry = fileURLToPath(import.meta.resolve(specifier, pathToFileURL(join(cwd, 'noop.js')).href));
    } catch {
      return null;
    }
  }
  let dir = dirname(entry);
  for (let depth = 0; depth < 12; depth += 1) {
    const info = await fs.stat(join(dir, 'package.json')).catch(() => null);
    if (info?.isFile()) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
