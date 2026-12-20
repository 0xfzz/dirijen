/**
 * Harness storage port: where an installed BYO harness lives on disk.
 *
 * Routes depend on this narrow interface rather than `node:fs`, and the host
 * decides the user directory.
 */

import { basename, dirname, extname, join } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { createManagedDirStorage } from '../shared/managed-dir-storage.ts';

export interface HarnessStoragePort {
  /** Directory a harness with `id` would be installed to; `null` when none is configured. */
  targetFor(id: string): string | null;
  exists(dir: string): Promise<boolean>;
  /** Copy a package directory into `target`, replacing any existing install. */
  installDirectory(source: string, target: string): Promise<void>;
  /** Copy ONE module file plus its sibling assets and manifest into `target`. */
  installModule(source: string, target: string): Promise<void>;
  /** Remove `dir` only when it lives inside the managed root. */
  uninstall(dir: string): Promise<boolean>;
}

const MODULE_EXTS = new Set(['.ts', '.mts', '.mjs', '.js', '.cjs', '.tsx']);

export function isModuleFile(path: string): boolean {
  return MODULE_EXTS.has(extname(path).toLowerCase());
}

export function createFsHarnessStorage(
  userAdaptersDir: string | null,
  fs: FileSystem = nodeFileSystem,
): HarnessStoragePort {
  const base = createManagedDirStorage(userAdaptersDir, 'adapter', fs);

  return {
    targetFor: base.targetFor,
    exists: base.exists,
    installDirectory: base.installDirectory,
    uninstall: base.uninstall,

    async installModule(source, target) {
      const managedTarget = base.assertManaged(target);
      await fs.rm(managedTarget, { recursive: true, force: true });
      await fs.mkdir(managedTarget, { recursive: true });
      await fs.cp(source, join(managedTarget, basename(source)));

      // Sibling `assets/` and `dirijen.adapter.json` come along when present.
      const sourceDir = dirname(source);
      const siblings = await fs.readdir(sourceDir).catch(() => [] as string[]);
      if (siblings.includes('assets')) {
        await fs.cp(join(sourceDir, 'assets'), join(managedTarget, 'assets'), { recursive: true });
      }
      if (siblings.includes('dirijen.adapter.json')) {
        await fs.cp(join(sourceDir, 'dirijen.adapter.json'), join(managedTarget, 'dirijen.adapter.json'));
      }
    },
  };
}

/** Derive the managed user adapter directory from the configured discovery sources. */
export function userAdaptersDirFromSources(
  sources: readonly { readonly type: string; readonly dir: string }[],
): string | null {
  return sources.find((source) => source.type === 'user')?.dir ?? null;
}
