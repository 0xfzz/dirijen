/**
 * `@dirijen/web-sdk/plugins` — the plugin-author-facing contract surface.
 *
 * Everything here is either declarative data or a type: a plugin imports its
 * manifest helpers and the context types from this one subpath and never needs
 * to know that the kernel keeps its lifecycle manager under `/server`.
 */

export * from './agent-manifest.ts';
export type {
  LifecycleManagerOptions,
  PluginLifecycleStore,
  PluginServerModule,
  PluginServerModuleLoader,
  PluginSnapshot,
  PluginStateRecord,
} from './lifecycle.ts';
export {
  activationExclusion,
  assertActivatable,
  assertPluginActivatable,
  isPluginRunning,
  isRunning,
} from './lifecycle-types.ts';
export * from './manifest.ts';
export * from './plugin-paths.ts';
export * from './protected-routes.ts';
export type {
  PluginResolution,
  ResolvedPlugin,
  ResolvedPluginStatus,
  ResolveOptions,
} from './resolver.ts';
export * from './sandbox-port.ts';
export * from './trust.ts';
