/**
 * `@dirijen/web-sdk/plugins` — the plugin-author-facing contract surface.
 *
 * Everything here is either declarative data or a type: a plugin imports its
 * manifest helpers and the context types from this one subpath and never needs
 * to know that the kernel keeps its lifecycle manager under `/server`.
 */

export type {
  LifecycleManagerOptions,
  PluginLifecycleStore,
  PluginServerModule,
  PluginServerModuleLoader,
  PluginSnapshot,
  PluginStateRecord,
} from './lifecycle.ts';
export * from './manifest.ts';
export type {
  PluginResolution,
  ResolvedPlugin,
  ResolvedPluginStatus,
  ResolveOptions,
} from './resolver.ts';
export * from './trust.ts';
