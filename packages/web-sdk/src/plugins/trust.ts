/**
 * Host-controlled trust policy for plugin layer and capability grants.
 *
 * A plugin manifest is untrusted input: it may claim `layer: 'builtin'` or
 * declare `wire:override` to escape safe mode and shadow host routes. The
 * effective tier always comes from the discovery source (see `discovery.ts`),
 * and this module is the single place that turns a discovered plugin into the
 * capabilities it actually receives. The kernel injects this policy into the
 * lifecycle manager, so changing it never changes a plugin-facing interface.
 *
 * Grants shape the context a plugin is handed; they do not sandbox its code.
 * Whether a package may be imported at all is the host's decision.
 */

import type { PluginCapability, PluginLayer, PluginSourceType } from './manifest.ts';
import { PLUGIN_SOURCE_RANK } from './manifest.ts';

/**
 * Capabilities that let a plugin act outside its own namespace.
 *
 * `agent:tools` is intentionally absent here: agent-callable tools receive only
 * the owning plugin's scoped KV/settings/log context and never raw kernel DB or
 * host I/O unless the plugin separately holds those privileged capabilities.
 */
const PRIVILEGED_CAPABILITIES: ReadonlySet<PluginCapability> = new Set<PluginCapability>([
  'hooks:core',
  'wire:override',
  'harness:provider',
  // Spawns agents and spends the user's model budget; only trusted sources may drive a run.
  'coordination:drive',
  // Attaches MCP servers (which can run commands) and environment to every agent session.
  'agent:session',
  // `db:own-tables` hands the plugin the raw kernel `DatabaseSync` (via scoped
  // migrations and, when granted, `ctx.db`), so it is host-controlled: only
  // trusted sources may hold it, and untrusted plugins keep the scoped KV/
  // settings surface instead.
  'db:own-tables',
  // Host I/O ports execute host binaries, touch the host filesystem, and open
  // loopback/websocket connections; never granted to untrusted sources.
  'host:process',
  'host:fs',
  'host:net',
]);

/** Tiers whose declarations the host trusts verbatim. */
const TRUSTED_LAYERS: ReadonlySet<PluginLayer> = new Set<PluginLayer>(['kernel', 'builtin']);

/** Sources the host controls explicitly (bundled, CLI-supplied, or project-local). */
export function isTrustedSource(source: PluginSourceType): boolean {
  return PLUGIN_SOURCE_RANK[source] <= PLUGIN_SOURCE_RANK.workspace;
}

export interface GrantSubject {
  readonly layer: PluginLayer;
  readonly source: PluginSourceType;
  readonly manifest: { readonly capabilities?: readonly PluginCapability[] };
}

/**
 * Compute the effective grants. Persisted grants, when explicitly supplied by
 * host policy, override the manifest declaration and are re-filtered on every
 * boot so a capability obtained while a plugin was trusted is not retained
 * after its source changes to an untrusted tier. The lifecycle manager always
 * derives grants from the current manifest instead of reading back its own
 * persisted snapshot, so manifest capability updates take effect on restart.
 */
export function grantedCapabilities(
  plugin: GrantSubject,
  persistedGrants?: readonly PluginCapability[] | null,
): readonly PluginCapability[] {
  const declared = persistedGrants ?? plugin.manifest.capabilities ?? [];
  if (TRUSTED_LAYERS.has(plugin.layer) || isTrustedSource(plugin.source)) return [...declared];
  return declared.filter((cap) => !PRIVILEGED_CAPABILITIES.has(cap));
}
