/**
 * Pure wrapper discovery rules (sourced by `cli/wrappers.ts`): specifier list
 * parsing, path-vs-package detection, package manifest entry selection, and
 * adapter-directory classification.
 */
import { isAbsolute } from 'node:path';

/** `--adapter` values first, then `DIRIJEN_ADAPTERS` (comma-separated). */
export function wrapperSpecifiers(flags: readonly string[], env: string | undefined): string[] {
  const fromEnv = (env ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return [...flags, ...fromEnv];
}

/** True when a specifier is a path (relative or absolute) rather than a package name. */
export function isPathSpecifier(specifier: string): boolean {
  return specifier.startsWith('.') || isAbsolute(specifier);
}

/** Choose the module entry a package manifest advertises (exports string/object or main). */
export function pickPackageEntry(pkg: Record<string, unknown>): string | undefined {
  const exportsField = pkg['exports'];
  if (typeof exportsField === 'string') return exportsField;
  if (typeof exportsField === 'object' && exportsField !== null && !Array.isArray(exportsField)) {
    const root = (exportsField as Record<string, unknown>)['.'] ?? exportsField;
    if (typeof root === 'string') return root;
    if (typeof root === 'object' && root !== null && !Array.isArray(root)) {
      const record = root as Record<string, unknown>;
      for (const key of ['bun', 'import', 'default']) {
        if (typeof record[key] === 'string') return record[key] as string;
      }
    }
  }
  return typeof pkg['main'] === 'string' ? pkg['main'] : undefined;
}

/**
 * Whether a directory counts as a discoverable adapter: its manifest names an
 * entry or its package declares one or has an index file, except explicit
 * `dirijenExample` packages.
 */
export function isAdapterDirectory(
  pkg: Record<string, unknown> | null,
  manifest: Record<string, unknown> | null,
  hasIndexFile: boolean,
): boolean {
  if (pkg?.['dirijenExample'] === true) return false;
  if (manifest && typeof manifest['entry'] === 'string') return true;
  if (pkg && pickPackageEntry(pkg) !== undefined) return true;
  return hasIndexFile;
}
