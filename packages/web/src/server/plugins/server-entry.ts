/**
 * Shared contained module loading for plugin server entries (boot and the
 * pre-scan that discovers `harness:provider` contributions).
 */

import { importContainedModule, resolveContainedEntry } from '@dirijen/platform';
import type { PluginServerModule, ResolvedPlugin } from '@dirijen/web-sdk/server';
import { registerHostSdkModuleResolver } from './sdk-resolver.ts';

type PluginEntryRef = Pick<ResolvedPlugin, 'root' | 'manifest'>;

/** Import a plugin's raw server entry module namespace, or `null` when absent/contained out. */
export async function importPluginEntryModule(
  plugin: PluginEntryRef,
): Promise<Record<string, unknown> | null> {
  registerHostSdkModuleResolver();
  const entry = plugin.manifest.server;
  if (!entry) return null;
  const entryPath = resolveContainedEntry(plugin.root, entry);
  if (entryPath === null) return null;
  return importContainedModule<Record<string, unknown>>(entryPath);
}

/** Import a plugin's server entry and unwrap its default/namespace module export. */
export async function loadPluginServerModule(plugin: PluginEntryRef): Promise<PluginServerModule | null> {
  const imported = await importPluginEntryModule(plugin);
  if (imported === null) return null;
  const candidate = imported['default'] ?? imported;
  if (typeof candidate !== 'object' || candidate === null) return null;
  return candidate as PluginServerModule;
}
