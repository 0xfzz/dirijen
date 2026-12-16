/**
 * Plugin contracts — the vocabulary every Dirijen plugin and the kernel share.
 *
 * These are **pure type + tiny-helper** definitions with no runtime dependency on
 * `@dirijen/web`, so a plugin living in its own directory/repository can import
 * them and stay acyclic (dependency inversion): the kernel and every plugin point
 * inward at this package, never at each other.
 *
 * The load-order fields (`requires` / `after` / `before` / `layer` / `priority`)
 * are deliberately declarative data, resolved by the kernel's topological sorter —
 * a plugin never reaches into another plugin to sequence itself.
 */

/** Where a plugin came from, highest precedence first when IDs collide. */
export type PluginLayer = 'kernel' | 'builtin' | 'harness' | 'user' | 'override';

export type PluginSourceType = 'builtin' | 'cli' | 'workspace' | 'user' | 'npm';

/**
 * Host-controlled source precedence. Discovery emits sources in this order and
 * the resolver uses the same table to dedupe by id, so precedence is computed
 * from data rather than from the order a caller happens to pass.
 */
export const PLUGIN_SOURCE_RANK: Readonly<Record<PluginSourceType, number>> = {
  builtin: 0,
  cli: 1,
  workspace: 2,
  user: 3,
  npm: 3,
};

/** Lifecycle states persisted per plugin; see the kernel's FSM. */
export type PluginLifecycleState =
  | 'discovered'
  | 'validated'
  | 'resolved'
  | 'initialized'
  | 'starting'
  | 'active'
  | 'degraded'
  | 'stopping'
  | 'disabled'
  | 'unloaded'
  | 'error';

/** What a plugin is allowed to do. The kernel grants these at activation. */
export type PluginCapability =
  | 'display:translate'
  | 'ui:slots'
  | 'ui:override'
  | 'ui:pages'
  | 'ui:contribute'
  | 'composer:providers'
  | 'theme:register'
  | 'commands:register'
  | 'storage:kv'
  | 'wire:routes'
  | 'wire:override'
  | 'hooks:core'
  | 'harness:provider'
  | 'db:own-tables'
  | 'events:publish';

const UI_CONTRIBUTE_IMPLIES: readonly PluginCapability[] = [
  'ui:slots',
  'ui:pages',
  'composer:providers',
  'display:translate',
];

/** Check whether a granted capability set satisfies a required capability (including domain aliases). */
export function hasGrantedCapability(
  granted: readonly PluginCapability[] | ReadonlySet<PluginCapability>,
  required: PluginCapability,
): boolean {
  const has = (cap: PluginCapability): boolean =>
    Array.isArray(granted) ? granted.includes(cap) : (granted as ReadonlySet<PluginCapability>).has(cap);
  if (has(required)) return true;
  if (required === 'ui:contribute') {
    return UI_CONTRIBUTE_IMPLIES.some((cap) => has(cap));
  }
  if ((UI_CONTRIBUTE_IMPLIES as readonly string[]).includes(required) && has('ui:contribute')) {
    return true;
  }
  if (
    required === 'commands:register' &&
    (has('ui:contribute') || has('ui:slots') || has('composer:providers'))
  ) {
    return true;
  }
  return false;
}

/** A plugin's JSON-serializable settings schema (a JSON-Schema subset). */
export interface PluginSettingsSchema {
  readonly type: 'object';
  readonly properties?: Readonly<Record<string, PluginSettingProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface PluginSettingProperty {
  readonly type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  readonly title?: string;
  readonly description?: string;
  readonly default?: unknown;
  readonly enum?: readonly (string | number)[];
  readonly items?: { readonly type: string };
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly pattern?: string;
  readonly format?: string;
}

/**
 * The manifest, mirrored between `package.json#dirijen` and an optional
 * `dirijen.plugin.json`. `server`/`client`/`styles` are entry paths relative to
 * the plugin root.
 */
export interface DirijenPluginManifest {
  /** Stable, unique, URL-safe plugin id (`^[a-z0-9][a-z0-9-]*$`). */
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  /** Semver range the plugin targets against the host's `apiVersion`. */
  readonly apiVersion: string;
  /** Plugin version; when omitted, discovery fills it from `package.json#version`. */
  readonly version?: string;
  /**
   * Declared tier. Advisory only: the host derives the effective `layer` from
   * the discovery source so a plugin cannot promote itself into a trusted tier.
   */
  readonly layer?: PluginLayer;
  /** Higher wins within a layer and, at runtime, in translator/hook/override chains. */
  readonly priority?: number;
  readonly requires?: readonly string[];
  readonly after?: readonly string[];
  readonly before?: readonly string[];
  readonly server?: string;
  readonly client?: string;
  readonly styles?: string;
  readonly capabilities?: readonly PluginCapability[];
  readonly settingsSchema?: PluginSettingsSchema;
}

/** A discovered plugin: its manifest plus where it was found. */
export interface DiscoveredPlugin {
  readonly manifest: DirijenPluginManifest;
  /** Effective, host-derived tier — never taken from the manifest. */
  readonly layer: PluginLayer;
  /** Absolute path to the plugin root (directory containing the manifest). */
  readonly root: string;
  /** How it was found, used for precedence + diagnostics. */
  readonly source: PluginSourceType;
}

/** Declarative identity helper so plugins autocomplete their own manifest. */
export function defineDirijenPlugin(manifest: DirijenPluginManifest): DirijenPluginManifest {
  return manifest;
}

import { SLUG_ID_RE, settingsSchemaProblems } from '../shared/manifest-validation.ts';

const PLUGIN_LAYERS: ReadonlySet<string> = new Set<PluginLayer>([
  'kernel',
  'builtin',
  'harness',
  'user',
  'override',
]);

const PLUGIN_CAPABILITIES: ReadonlySet<string> = new Set<PluginCapability>([
  'display:translate',
  'ui:slots',
  'ui:override',
  'ui:pages',
  'ui:contribute',
  'composer:providers',
  'theme:register',
  'commands:register',
  'storage:kv',
  'wire:routes',
  'wire:override',
  'hooks:core',
  'harness:provider',
  'db:own-tables',
  'events:publish',
]);

/** Cheap structural validation used by discovery; the scaffold uses a template instead. */
/** Type-guard form of {@link validatePluginManifest}: true when the value is usable as a manifest. */
export function isPluginManifest(manifest: unknown): manifest is DirijenPluginManifest {
  return validatePluginManifest(manifest).length === 0;
}

export function validatePluginManifest(manifest: unknown): string[] {
  const problems: string[] = [];
  if (typeof manifest !== 'object' || manifest === null) return ['manifest is not an object'];
  const m = manifest as Partial<DirijenPluginManifest>;
  if (typeof m.id !== 'string' || !SLUG_ID_RE.test(m.id)) {
    problems.push('id must match ^[a-z0-9][a-z0-9-]*$');
  }
  if (typeof m.displayName !== 'string' || m.displayName.trim() === '') {
    problems.push('displayName is required');
  }
  if (typeof m.apiVersion !== 'string' || m.apiVersion.trim() === '') {
    problems.push('apiVersion is required');
  }
  if (m.version !== undefined && (typeof m.version !== 'string' || m.version.trim() === '')) {
    problems.push('version must be a non-empty string');
  }
  if (m.layer !== undefined && !PLUGIN_LAYERS.has(m.layer)) {
    problems.push(`layer must be one of ${[...PLUGIN_LAYERS].join(', ')}`);
  }
  if (m.priority !== undefined && (typeof m.priority !== 'number' || !Number.isFinite(m.priority))) {
    problems.push('priority must be a finite number');
  }
  if (m.capabilities !== undefined) {
    if (!Array.isArray(m.capabilities)) {
      problems.push('capabilities must be an array');
    } else {
      const unknown = m.capabilities.filter((cap) => !PLUGIN_CAPABILITIES.has(String(cap)));
      if (unknown.length > 0) problems.push(`unknown capabilities: ${unknown.join(', ')}`);
    }
  }
  for (const key of ['requires', 'after', 'before'] as const) {
    const value = m[key];
    if (value !== undefined && !Array.isArray(value)) problems.push(`${key} must be an array`);
  }
  if (m.settingsSchema !== undefined) {
    problems.push(...settingsSchemaProblems(m.settingsSchema));
  }
  return problems;
}
