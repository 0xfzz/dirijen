/**
 * The adapter-harness manifest: metadata a BYO harness package declares about
 * ITSELF, so a host can discover, render and configure it without importing it.
 *
 * Two ceremony levels, both supported by `@dirijen/cli` and `@dirijen/web`:
 *
 *   - **Zero manifest.** A single `.ts`/`.mjs` file (or a package with no
 *     manifest) exporting `createAdapter(options?)`. It still works; it just has
 *     no declared display name, icon or settings form.
 *   - **Manifest.** `dirijen.adapter.json`, or `package.json#dirijenAdapter`,
 *     describing the id, brand marks and the settings the host may collect.
 *
 * This module is TYPES PLUS PURE HELPERS ONLY. It never imports `@dirijen/web`,
 * never touches the filesystem, and never executes the harness: an adapter
 * package's only contract dependency is `@dirijen/protocol/adapter`.
 */

// `@dirijen/protocol` is the pure subpath: importing the package ROOT here
// would drag core's runtime (sqlite driver, `createRequire`) into the browser
// bundle, because this module is re-exported from the shared SDK barrel.
import type { AdapterSource } from '@dirijen/protocol';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import type { PluginSettingsSchema } from '../plugins/manifest.ts';
import { SLUG_ID_RE, settingsSchemaProblems } from '../shared/manifest-validation.ts';

/** Where an adapter package declares its metadata. */
export interface DirijenAdapterIcons {
  /** Light-surface mark, relative to the package root. */
  readonly light?: string;
  /** Dark-surface mark, relative to the package root. */
  readonly dark?: string;
}

export interface DirijenAdapterManifest {
  /** Stable, URL-safe id — it becomes the `AgentAdapter.id` and the wire id. */
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  /** The contract major this package was written against (`CONTRACT_VERSION`). */
  readonly contractVersion: number;
  /** Package version; discovery fills it from `package.json#version` when absent. */
  readonly version?: string;
  /** Module entry, relative to the package root, exporting `createAdapter`. */
  readonly entry: string;
  readonly homepage?: string;
  readonly icons?: DirijenAdapterIcons;
  /** The settings a host may collect and pass to `createAdapter(settings)`. */
  readonly settingsSchema?: PluginSettingsSchema;
}

/**
 * Discovery precedence — LOWER wins.
 *
 * A local BYO harness deliberately outranks an installed wrapper of the same id, so
 * "point my checkout at a fork without waiting for a release" is configuration
 * rather than a patch. A `builtin` wrapper is the last resort.
 */
export const ADAPTER_SOURCE_RANK: Readonly<Record<AdapterSource, number>> = {
  cli: 0,
  workspace: 1,
  user: 2,
  npm: 2,
  plugin: 3,
  builtin: 4,
};

/** Declarative identity helper so adapter packages autocomplete their own manifest. */
export function defineDirijenAdapterManifest(manifest: DirijenAdapterManifest): DirijenAdapterManifest {
  return manifest;
}

/** A relative, forward-slash path that cannot escape the package root. */
function relativePathProblem(field: string, value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return `${field} must be a non-empty path`;
  if (value.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(value)) {
    return `${field} must be relative to the package root`;
  }
  if (value.split(/[\\/]/).includes('..')) return `${field} must not escape the package root`;
  return null;
}

/**
 * Validate a manifest-shaped object.
 *
 * Returns every problem found, not the first: a host showing "why this harness
 * was rejected" is far more useful with the whole list than with a single line.
 * An empty array means the manifest is usable.
 */
/** Type-guard form of {@link validateAdapterManifest}: true when the value is usable as a manifest. */
export function isAdapterManifest(input: unknown): input is DirijenAdapterManifest {
  return validateAdapterManifest(input).length === 0;
}

export function validateAdapterManifest(input: unknown): string[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return ['manifest must be an object'];
  }
  const manifest = input as Partial<DirijenAdapterManifest>;
  const problems: string[] = [];

  if (typeof manifest.id !== 'string' || !SLUG_ID_RE.test(manifest.id)) {
    problems.push('id must be a lowercase slug matching ^[a-z0-9][a-z0-9-]*$');
  }
  if (typeof manifest.displayName !== 'string' || manifest.displayName.trim() === '') {
    problems.push('displayName must be a non-empty string');
  }
  if (manifest.description !== undefined && typeof manifest.description !== 'string') {
    problems.push('description must be a string');
  }
  if (manifest.contractVersion !== CONTRACT_VERSION) {
    problems.push(`contractVersion must be ${CONTRACT_VERSION} (got ${String(manifest.contractVersion)})`);
  }
  if (manifest.version !== undefined && typeof manifest.version !== 'string') {
    problems.push('version must be a string');
  }
  const entryProblem = relativePathProblem('entry', manifest.entry);
  if (entryProblem !== null) problems.push(entryProblem);

  if (manifest.homepage !== undefined && typeof manifest.homepage !== 'string') {
    problems.push('homepage must be a string');
  }
  if (manifest.icons !== undefined) {
    if (typeof manifest.icons !== 'object' || manifest.icons === null) {
      problems.push('icons must be an object');
    } else {
      for (const key of ['light', 'dark'] as const) {
        const value = manifest.icons[key];
        if (value === undefined) continue;
        const problem = relativePathProblem(`icons.${key}`, value);
        if (problem !== null) problems.push(problem);
      }
    }
  }
  if (manifest.settingsSchema !== undefined)
    problems.push(...settingsSchemaProblems(manifest.settingsSchema));

  return problems;
}
