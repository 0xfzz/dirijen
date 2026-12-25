/**
 * Injectable module-resolution port for host services that locate installed
 * harness packages.
 *
 * The Node/Bun binding uses `createRequire` anchored at a conventional
 * `package.json` path (never a fake `noop.js` file) with an `import.meta.resolve`
 * fallback. Tests and embedded hosts can supply a deterministic fake resolver
 * instead of touching the real module graph.
 */

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface ModuleResolver {
  /** Resolve a package specifier's entry file from `fromDir`, or `null` when unresolved. */
  resolveEntry(specifier: string, fromDir: string): Promise<string | null>;
}

export function createNodeModuleResolver(): ModuleResolver {
  return {
    async resolveEntry(specifier, fromDir) {
      const anchor = join(fromDir, 'package.json');
      try {
        return createRequire(anchor).resolve(specifier);
      } catch {
        try {
          return fileURLToPath(import.meta.resolve(specifier, pathToFileURL(anchor).href));
        } catch {
          return null;
        }
      }
    },
  };
}

/** Stateless default binding used when a caller does not inject one. */
export const nodeModuleResolver: ModuleResolver = createNodeModuleResolver();
