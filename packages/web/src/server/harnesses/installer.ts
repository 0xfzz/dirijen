/**
 * Harness install-source classification and package-root resolution.
 */

import { dirname, join, resolve } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { HttpError } from '@dirijen/web-sdk/server';
import { type ModuleResolver, nodeModuleResolver } from '../module-resolver.ts';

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

/**
 * Where a package specifier actually lives on disk, for manifest + icon reads.
 *
 * Both module resolution and the upward `package.json` walk go through
 * injected ports/FileSystem; there is no fixed depth cap and no synthetic
 * `noop.js` anchor file.
 */
export async function packageRootOf(
  specifier: string,
  cwd: string,
  fs: FileSystem = nodeFileSystem,
  resolver: ModuleResolver = nodeModuleResolver,
): Promise<string | null> {
  const entry = await resolver.resolveEntry(specifier, cwd);
  if (entry === null) return null;
  let dir = dirname(entry);
  for (;;) {
    const info = await fs.stat(join(dir, 'package.json')).catch(() => null);
    if (info?.isFile()) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
