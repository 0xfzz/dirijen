/**
 * Loading wrappers for the CLI.
 *
 * Core ships no harness, so a terminal user names the wrappers to load: a
 * package name (`@dirijen/adapter-example`) or a path. Module import and the
 * export convention (`createAdapter`, default factory, default value/array)
 * live in `@dirijen/exec`'s shared adapter loader so the CLI and web host
 * cannot drift apart.
 *
 * `adapter-loader.ts` owns the single loader/discovery implementation; this
 * module binds its Node path/home/cwd platform port and keeps the established
 * `wrappers.ts` export names for existing consumers.
 */
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHomeDir } from '@dirijen/platform/env';
import type { AgentAdapter } from '@dirijen/protocol';
import {
  type AdapterFailureReporter,
  AdapterLoader,
  type AdapterLoaderOptions,
  type AdapterLoaderPlatform,
  type LoadReadOnlyAdaptersOptions,
  type Wrappers,
} from './adapter-loader.ts';

export {
  type AdapterDiscoverOptions,
  type AdapterFailure,
  type AdapterFailureReporter,
  AdapterLoader,
  type AdapterLoaderOptions,
  type AdapterLoaderPlatform,
  type AdapterLoadOptions,
  type AdapterPathPort,
  dedupeAdapters,
  type LoadReadOnlyAdaptersOptions,
  type Wrappers,
} from './adapter-loader.ts';
export { wrapperSpecifiers } from './wrapper-spec.ts';

/** Node-backed path/process platform port used by the default CLI loader. */
export const nodeAdapterLoaderPlatform: AdapterLoaderPlatform = {
  path: { isAbsolute, resolve, join, dirname },
  cwd: () => process.cwd(),
  homedir: () => resolveHomeDir(process.env),
  defaultEntryPath: () => fileURLToPath(import.meta.url),
};

export interface NodeAdapterLoaderOptions extends Omit<AdapterLoaderOptions, 'platform'> {
  readonly platform?: AdapterLoaderPlatform | undefined;
}

/** Create the single CLI adapter loader with the Node platform port bound. */
export function createAdapterLoader(options: NodeAdapterLoaderOptions = {}): AdapterLoader {
  return new AdapterLoader({
    ...options,
    platform: options.platform ?? nodeAdapterLoaderPlatform,
  });
}

/** Load explicit specifiers (package names or paths) once, deduped by adapter id. */
export async function loadWrappers(
  specifiers: readonly string[],
  cwd = nodeAdapterLoaderPlatform.cwd(),
): Promise<Wrappers> {
  return createAdapterLoader({ cwd }).loadExplicit(specifiers);
}

/** Discover readable adapters from explicit specifiers, configured roots, and defaults. */
export async function loadReadOnlyAdapters(
  options: LoadReadOnlyAdaptersOptions = {},
): Promise<AgentAdapter[]> {
  const loader = createAdapterLoader({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.home !== undefined ? { home: options.home } : {}),
    ...(options.cliEntryPath !== undefined ? { cliEntryPath: options.cliEntryPath } : {}),
    ...(options.roots !== undefined ? { roots: options.roots } : {}),
    ...(options.includeDefaultRoots !== undefined
      ? { includeDefaultRoots: options.includeDefaultRoots }
      : {}),
    ...(options.ancestorDepth !== undefined ? { ancestorDepth: options.ancestorDepth } : {}),
    ...(options.onFailure !== undefined ? { onFailure: options.onFailure as AdapterFailureReporter } : {}),
  });
  return loader.discover({ explicitSpecifiers: options.explicitSpecifiers });
}
