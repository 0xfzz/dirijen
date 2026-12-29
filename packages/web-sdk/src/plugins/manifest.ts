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

import { isRecord } from '@dirijen/protocol';
import * as v from 'valibot';
import {
  nonEmptyStringArraySchema,
  SLUG_ID_RE,
  settingsSchemaProblems,
} from '../shared/manifest-validation.ts';
import {
  PLUGIN_CAPABILITIES,
  PLUGIN_LAYER_RANK,
  PLUGIN_LAYERS,
  PLUGIN_LIFECYCLE_STATES,
  PLUGIN_SETTING_TYPES,
  PLUGIN_SOURCE_RANK,
  PLUGIN_SOURCE_TYPES,
  type PluginCapability,
  type PluginLayer,
  type PluginLifecycleState,
  type PluginSettingType,
  type PluginSourceType,
} from '../shared/plugin-vocabularies.ts';
import { agentManifestProblems, type PluginAgentManifest } from './agent-manifest.ts';
import { pluginDistAssetPath } from './plugin-paths.ts';
import { isValidSemverRange } from './semver.ts';

export type { PluginCapability, PluginLayer, PluginLifecycleState, PluginSettingType, PluginSourceType };
export {
  PLUGIN_CAPABILITIES,
  PLUGIN_LAYER_RANK,
  PLUGIN_LAYERS,
  PLUGIN_LIFECYCLE_STATES,
  PLUGIN_SETTING_TYPES,
  PLUGIN_SOURCE_RANK,
  PLUGIN_SOURCE_TYPES,
};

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
  readonly type: PluginSettingType;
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
  /** What job this plugin does for an agent; required to offer Auto mode. */
  readonly agent?: PluginAgentManifest;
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

const PLUGIN_LAYER_SET: ReadonlySet<string> = new Set(PLUGIN_LAYERS);
const PLUGIN_CAPABILITY_SET: ReadonlySet<string> = new Set(PLUGIN_CAPABILITIES);

function checked(
  predicate: (value: unknown) => boolean,
  message: v.ErrorMessage<v.CheckIssue<unknown>>,
): v.GenericSchema<unknown> {
  return v.pipe(v.unknown(), v.check(predicate, message));
}

const pluginManifestSchema = v.looseObject({
  id: checked(
    (value) => typeof value === 'string' && SLUG_ID_RE.test(value),
    'id must match ^[a-z0-9][a-z0-9-]*$',
  ),
  displayName: checked(
    (value) => typeof value === 'string' && value.trim() !== '',
    'displayName is required',
  ),
  apiVersion: v.pipe(
    v.unknown(),
    v.check((value) => typeof value === 'string' && value.trim() !== '', 'apiVersion is required'),
    // Only a present string can be a bad range; a missing one is already reported above.
    v.check(
      (value) => typeof value !== 'string' || value.trim() === '' || isValidSemverRange(value),
      'apiVersion must be a valid semver range such as ^2.0.0 (or *)',
    ),
  ),
  version: v.optional(
    checked(
      (value) => typeof value === 'string' && value.trim() !== '',
      'version must be a non-empty string',
    ),
  ),
  layer: v.optional(
    checked(
      (value) => typeof value === 'string' && PLUGIN_LAYER_SET.has(value),
      `layer must be one of ${PLUGIN_LAYERS.join(', ')}`,
    ),
  ),
  priority: v.optional(
    checked(
      (value) => typeof value === 'number' && Number.isFinite(value),
      'priority must be a finite number',
    ),
  ),
  capabilities: v.optional(
    v.pipe(
      v.unknown(),
      v.check((value) => Array.isArray(value), 'capabilities must be an array'),
      v.check(
        (value) =>
          !Array.isArray(value) ||
          value.every((cap) => typeof cap === 'string' && PLUGIN_CAPABILITY_SET.has(cap)),
        (issue) => {
          const unknown = (issue.input as readonly unknown[]).filter(
            (cap) => !PLUGIN_CAPABILITY_SET.has(String(cap)),
          );
          return `unknown capabilities: ${unknown.join(', ')}`;
        },
      ),
    ),
  ),
  requires: v.optional(nonEmptyStringArraySchema('requires')),
  after: v.optional(nonEmptyStringArraySchema('after')),
  before: v.optional(nonEmptyStringArraySchema('before')),
  description: v.optional(checked((value) => typeof value === 'string', 'description must be a string')),
  server: v.optional(
    checked(
      (value) =>
        typeof value === 'string' &&
        value.trim() !== '' &&
        !value.startsWith('/') &&
        !/^[a-zA-Z]:[\\/]/.test(value) &&
        !value.split(/[\\/]/).includes('..'),
      'server must be a relative path inside the plugin root',
    ),
  ),
  client: v.optional(
    checked(
      (value) => typeof value === 'string' && pluginDistAssetPath(value) !== null,
      'client must be a relative path inside dist/',
    ),
  ),
  styles: v.optional(
    checked(
      (value) => typeof value === 'string' && pluginDistAssetPath(value) !== null,
      'styles must be a relative path inside dist/',
    ),
  ),
  // Detailed settings validation runs via settingsSchemaProblems after parse so
  // every problem is reported individually.
  settingsSchema: v.optional(v.unknown()),
  // Validated by `agentManifestProblems` after parse, for the same reason as `settingsSchema`.
  agent: v.optional(v.unknown()),
});

const pluginManifestObjectSchema = checked((value) => isRecord(value), 'manifest is not an object');

/** Every key a plugin manifest may carry. Anything else is ignored by the host and reported by {@link unknownManifestKeys}. */
export const KNOWN_PLUGIN_MANIFEST_KEYS: ReadonlySet<string> = new Set([
  'id',
  'displayName',
  'description',
  'apiVersion',
  'version',
  'layer',
  'priority',
  'requires',
  'after',
  'before',
  'server',
  'client',
  'styles',
  'capabilities',
  'settingsSchema',
  'agent',
]);

/** Manifest keys the host does not know, so a misspelled `capabilites` is noticed instead of silently ignored. */
export function unknownManifestKeys(manifest: unknown): string[] {
  if (!isRecord(manifest)) return [];
  return Object.keys(manifest).filter((key) => !KNOWN_PLUGIN_MANIFEST_KEYS.has(key));
}

/** Shared manifest validation used by discovery, dev tooling, and scaffolds. */
/** Type-guard form of {@link validatePluginManifest}: true when the value is usable as a manifest. */
export function isPluginManifest(manifest: unknown): manifest is DirijenPluginManifest {
  return validatePluginManifest(manifest).length === 0;
}

export function validatePluginManifest(manifest: unknown): string[] {
  const objectGate = v.safeParse(pluginManifestObjectSchema, manifest);
  if (!objectGate.success) return objectGate.issues.map((issue) => issue.message);

  const record = manifest as Record<string, unknown>;
  const parsed = v.safeParse(pluginManifestSchema, {
    id: record['id'],
    displayName: record['displayName'],
    apiVersion: record['apiVersion'],
    version: record['version'],
    layer: record['layer'],
    priority: record['priority'],
    capabilities: record['capabilities'],
    requires: record['requires'],
    after: record['after'],
    before: record['before'],
    ...record,
  });
  const problems = parsed.success ? [] : parsed.issues.map((issue) => issue.message);
  if (isRecord(manifest) && manifest['settingsSchema'] !== undefined) {
    problems.push(...settingsSchemaProblems(manifest['settingsSchema']));
  }
  if (isRecord(manifest)) {
    const capabilities = Array.isArray(manifest['capabilities']) ? manifest['capabilities'] : undefined;
    problems.push(...agentManifestProblems(manifest['agent'], capabilities));
  }
  return problems;
}
