/**
 * Pure plugin-bootstrap policy helpers.
 *
 * Extracted from `plugins/bootstrap.ts`: revision query stamping, safe-mode
 * filtering, active-entry diff disposal, activation epoch bump, and lifecycle
 * frame action classification.
 */
import type { PluginCapability } from '@dirijen/web-sdk';
import type { PluginBootstrapEntry, PluginBootstrapResponse } from '@dirijen/web-sdk/contracts';

/** Stamp a revision query onto non-data/non-empty bundle URLs. */
export function withRevision(url: string, rev: string | undefined): string {
  if (rev === undefined || rev === '' || url.startsWith('data:') || url.startsWith('blob:')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}rev=${encodeURIComponent(rev)}`;
}

/** Server safe mode or explicit request disables every non-builtin plugin. */
export function effectiveBootstrapSafeMode(requested: boolean, serverSafeMode: boolean | undefined): boolean {
  return requested || serverSafeMode === true;
}

/** Keep builtins always; keep non-builtins only outside safe mode. */
export function bootstrapEntryActive(
  plugin: Pick<PluginBootstrapEntry, 'layer'>,
  safeMode: boolean,
): boolean {
  return !(safeMode && plugin.layer !== 'builtin');
}

/** Currently active plugin ids that disappeared from the new bootstrap list. */
export function pluginsToDispose(activeIds: readonly string[], nextIds: readonly string[]): string[] {
  const keep = new Set(nextIds);
  return activeIds.filter((id) => !keep.has(id));
}

/** First activation uses no bump; later activations stamp the epoch. */
export function fallbackBumpForEpoch(epoch: number): string {
  return epoch > 1 ? String(epoch) : '';
}

/** Effective grants: host-filtered list first, then manifest caps, else empty. */
export function effectivePluginCapabilities(
  plugin: Pick<PluginBootstrapEntry, 'grantedCaps' | 'capabilities'>,
  grants: ReadonlyMap<string, readonly PluginCapability[]> | undefined,
  pluginId: string,
): readonly PluginCapability[] {
  return plugin.grantedCaps ?? grants?.get(pluginId) ?? plugin.capabilities ?? [];
}

export type LifecycleAction = 'dispose' | 'bootstrap' | 'ignore';

/** Server lifecycle frames: disable/uninstall dispose; enable/install/reload/reorder rebootstrap. */
export function lifecycleActionDecision(action: string | undefined): LifecycleAction {
  if (action === 'disabled' || action === 'uninstalled') return 'dispose';
  if (action === 'enabled' || action === 'installed' || action === 'reloaded' || action === 'reordered') {
    return 'bootstrap';
  }
  return 'ignore';
}

export function lifecycleTargetId(
  data: { readonly pluginId?: string } | undefined,
  itemPluginId: string | undefined,
): string | undefined {
  return data?.pluginId ?? itemPluginId;
}

/** Entries that the bootstrap loop activates (null response = failure, no entries). */
export function activeBootstrapEntries(
  bootstrap: PluginBootstrapResponse | null,
  requestedSafeMode: boolean,
): PluginBootstrapEntry[] {
  if (bootstrap === null) return [];
  const effectiveSafeMode = effectiveBootstrapSafeMode(requestedSafeMode, bootstrap.safeMode);
  return (bootstrap.plugins ?? []).filter((plugin) => bootstrapEntryActive(plugin, effectiveSafeMode));
}
