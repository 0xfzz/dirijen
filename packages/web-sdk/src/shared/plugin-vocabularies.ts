/**
 * Canonical plugin vocabulary definitions shared by plugin contracts, manifest
 * validation, trust/lifecycle code, and the client wire decoders.
 *
 * Kept dependency-free (no valibot, no Node bindings) so every layer can import
 * the single source of truth without creating a cycle through `plugins/manifest.ts`.
 * `plugins/manifest.ts` re-exports these names for backwards compatibility.
 */

/** Where a plugin came from, highest precedence first when IDs collide. */
export const PLUGIN_LAYERS = ['kernel', 'builtin', 'harness', 'user', 'override'] as const;
export type PluginLayer = (typeof PLUGIN_LAYERS)[number];

/** Single precedence table for layers; higher rank wins contribution/override order. */
export const PLUGIN_LAYER_RANK: Readonly<Record<PluginLayer, number>> = {
  kernel: 0,
  builtin: 1,
  harness: 2,
  user: 3,
  override: 4,
};

export const PLUGIN_SOURCE_TYPES = ['builtin', 'cli', 'workspace', 'user', 'npm'] as const;
export type PluginSourceType = (typeof PLUGIN_SOURCE_TYPES)[number];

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
export const PLUGIN_LIFECYCLE_STATES = [
  'discovered',
  'validated',
  'resolved',
  'initialized',
  'starting',
  'active',
  'degraded',
  'stopping',
  'disabled',
  'unloaded',
  'error',
] as const;
export type PluginLifecycleState = (typeof PLUGIN_LIFECYCLE_STATES)[number];

/** What a plugin is allowed to do. The kernel grants these at activation. */
export const PLUGIN_CAPABILITIES = [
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
  'agent:tools',
  'agent:session',
  'coordination:drive',
  'host:process',
  'host:fs',
  'host:net',
] as const;
export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

/** JSON-schema subset setting types accepted in a plugin manifest. */
export const PLUGIN_SETTING_TYPES = ['string', 'number', 'integer', 'boolean', 'array'] as const;
export type PluginSettingType = (typeof PLUGIN_SETTING_TYPES)[number];
