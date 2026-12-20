/**
 * Shared managed-directory filesystem storage primitive for BYO harnesses and
 * user-installed plugins. Guarantees containment inside the configured root on
 * every install and uninstall operation.
 */

import { join, resolve } from 'node:path';
import { cp, mkdir, rm, stat } from '@dirijen/platform/fs';
import { isPathInside } from '../files/fs-safety.ts';

export interface ManagedDirStorage {
  readonly root: string | null;
  targetFor(id: string): string | null;
  exists(dir: string): Promise<boolean>;
  assertManaged(dir: string): string;
  installDirectory(source: string, target: string): Promise<void>;
  uninstall(dir: string): Promise<boolean>;
}

export function createManagedDirStorage(baseDir: string | null, kind: string): ManagedDirStorage {
  const root = baseDir === null ? null : resolve(baseDir);

  const assertManaged = (dir: string): string => {
    const target = resolve(dir);
    if (root === null || target === root || !isPathInside(root, target)) {
      throw new Error(`'${dir}' is not inside the managed ${kind} directory`);
    }
    return target;
  };

  return {
    root,
    targetFor: (id) => (root === null ? null : join(root, id)),

    async exists(dir) {
      return (await stat(dir).catch(() => null)) !== null;
    },

    assertManaged,

    async installDirectory(source, target) {
      const managedTarget = assertManaged(target);
      await rm(managedTarget, { recursive: true, force: true });
      await mkdir(managedTarget, { recursive: true });
      await cp(source, managedTarget, { recursive: true });
    },

    async uninstall(dir) {
      const target = resolve(dir);
      if (root === null || target === root || !isPathInside(root, target)) return false;
      await rm(target, { recursive: true, force: true });
      return true;
    },
  };
}
