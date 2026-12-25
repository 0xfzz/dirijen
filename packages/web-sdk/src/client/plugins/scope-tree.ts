import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { CapabilityToken, ScopeSnapshot } from './scope-tree-core.ts';

export * from './scope-tree-core.ts';

export function subscribeScopeRuntime(listener: () => void): () => void {
  return getDefaultClientRuntime().scopes.subscribe(listener);
}

export function getScopeRuntimeSnapshot(): number {
  return getDefaultClientRuntime().scopes.getSnapshot();
}

export function getActiveScope(): ScopeSnapshot {
  return getDefaultClientRuntime().scopes.active();
}

export function setActiveScope(scope: ScopeSnapshot): void {
  getDefaultClientRuntime().scopes.setActive(scope);
}

export function provideScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  scope: ScopeSnapshot,
  instance: TCapability,
): () => void {
  return getDefaultClientRuntime().scopes.provide(token, scope, instance);
}

/**
 * Resolve a typed capability handle matched to `explicitScope` (or the focused
 * active scope when omitted). Returns `undefined` when no live provider matches.
 */
export function resolveScopedCapability<TCapability>(
  token: CapabilityToken<TCapability>,
  explicitScope?: ScopeSnapshot,
): TCapability | undefined {
  return getDefaultClientRuntime().scopes.resolve(token, explicitScope);
}
