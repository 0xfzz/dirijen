/**
 * User-tier plugin storage port.
 *
 * Install/uninstall touch the filesystem; routes depend on this narrow port
 * (not `node:fs`) and the host decides where the user plugin directory lives.
 */

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { createManagedDirStorage } from '../shared/managed-dir-storage.ts';
import type { PluginSource } from './discovery.ts';

export interface PluginStoragePort {
  /** Directory a plugin with `id` would be installed to; `null` when none is configured. */
  targetFor(id: string): string | null;
  exists(dir: string): Promise<boolean>;
  /** Copy `source` into `target`, replacing any existing directory. */
  install(source: string, target: string): Promise<void>;
  /** Remove `dir` only when it lives inside the managed user plugin root. */
  uninstall(dir: string): Promise<boolean>;
}

/** Filesystem-backed storage rooted at `userPluginsDir` (or disabled when `null`). */
export function createFsPluginStorage(
  userPluginsDir: string | null,
  fs: FileSystem = nodeFileSystem,
): PluginStoragePort {
  const base = createManagedDirStorage(userPluginsDir, 'plugin', fs);
  return {
    targetFor: base.targetFor,
    exists: base.exists,
    install: base.installDirectory,
    uninstall: base.uninstall,
  };
}

/** Derive the user plugin directory from the configured discovery sources. */
export function userPluginsDirFromSources(sources: readonly PluginSource[]): string | null {
  return sources.find((source) => source.type === 'user')?.dir ?? null;
}
