/**
 * Style source libraries: UI packages whose class names a plugin's own CSS build must scan.
 *
 * A plugin's Tailwind build normally scans only its client entry folder, so classes used by a shared
 * UI library it imports (the annotation toolkit, say) would be missing from the plugin's CSS. A library
 * opts in with `"dirijenStyleSource": "<dir>"` in its own `package.json`; every plugin that depends on it
 * then scans that directory too. No host stylesheet edit, no per-plugin config.
 */

import { dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { readJsonFileSync } from '@dirijen/platform';
import { isRecord } from '../shared/primitives.ts';
import type { ModuleLoaderPort } from './ports.ts';

export const STYLE_SOURCE_KEY = 'dirijenStyleSource';

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies'] as const;

function dependencyNames(pkg: unknown): string[] {
  if (!isRecord(pkg)) return [];
  const names = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const table = pkg[field];
    if (isRecord(table)) for (const name of Object.keys(table)) names.add(name);
  }
  return [...names].sort();
}

/** A relative path that stays inside the package: no absolute paths, no `..` segments. */
function insidePackage(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '' || isAbsolute(value)) return false;
  return !normalize(value).split(/[\\/]/).includes('..');
}

/** Absolute directories to scan for a plugin rooted at `root`, from its declared dependencies. */
export function resolveStyleSourceDirs(root: string, moduleLoader: ModuleLoaderPort): string[] {
  const manifestPath = join(root, 'package.json');
  let pkg: unknown;
  try {
    pkg = readJsonFileSync(manifestPath);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const name of dependencyNames(pkg)) {
    try {
      const depPkgPath = moduleLoader.resolve(`${name}/package.json`, manifestPath);
      const depPkg = readJsonFileSync(depPkgPath);
      const declared = isRecord(depPkg) ? depPkg[STYLE_SOURCE_KEY] : undefined;
      if (insidePackage(declared)) dirs.push(resolve(dirname(depPkgPath), declared));
    } catch {
      // Not resolvable from this plugin, or no package.json export: nothing to scan.
    }
  }
  return dirs;
}
