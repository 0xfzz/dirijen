/**
 * User-tier plugin storage port.
 *
 * Install/uninstall touch the filesystem; routes depend on this narrow port
 * (not `node:fs`) and the host decides where the user plugin directory lives.
 */

import { cp, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isPathInside } from '../files/fs-safety.ts';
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
export function createFsPluginStorage(userPluginsDir: string | null): PluginStoragePort {
  const root = userPluginsDir === null ? null : resolve(userPluginsDir);
  return {
    targetFor: (id) => (root === null ? null : join(root, id)),
    async exists(dir) {
      return (await stat(dir).catch(() => null)) !== null;
    },
    async install(source, target) {
      await rm(target, { recursive: true, force: true });
      await cp(source, target, { recursive: true });
    },
    async uninstall(dir) {
      const target = resolve(dir);
      // Never delete the managed root itself.
      if (root === null || target === root || !isPathInside(root, target)) return false;
      await rm(dir, { recursive: true, force: true });
      return true;
    },
  };
}

/** Derive the user plugin directory from the configured discovery sources. */
export function userPluginsDirFromSources(sources: readonly PluginSource[]): string | null {
  return sources.find((source) => source.type === 'user')?.dir ?? null;
}
