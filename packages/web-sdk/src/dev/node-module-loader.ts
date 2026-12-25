import { createRequire } from 'node:module';
import type { ModuleLoaderPort } from './ports.ts';

/**
 * Default Node/Bun module resolver adapter. Keeping `createRequire` behind this
 * port lets bundler/linter tests inject export lists and TypeScript modules
 * without touching the real module graph.
 */
export function createNodeModuleLoader(): ModuleLoaderPort {
  return {
    resolve(specifier, from) {
      return createRequire(from).resolve(specifier);
    },
    load(specifier, from) {
      return createRequire(from)(specifier);
    },
  };
}
