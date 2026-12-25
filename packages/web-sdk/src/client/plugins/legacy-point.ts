/**
 * Stable proxy for a legacy module-level extension-point export while client
 * runtimes own their own points. New code must use `runtime.extensions.points`
 * (or `useClientRuntime().extensions.points`); these proxies delegate to the
 * installed default runtime so existing deep imports keep working.
 */
import type { ExtensionPoint } from '../../shared/extension-registry.ts';

export const LEGACY_EXTENSION_POINT = Symbol.for('dirijen.web-sdk.legacy-extension-point');

export type ExtensionPointResolver<TSpec, TContext> = () => ExtensionPoint<TSpec, TContext>;

export interface LegacyExtensionPoint<TSpec, TContext = unknown> extends ExtensionPoint<TSpec, TContext> {
  readonly [LEGACY_EXTENSION_POINT]: true;
}

export function createLegacyExtensionPoint<TSpec, TContext = unknown>(
  resolve: ExtensionPointResolver<TSpec, TContext>,
): ExtensionPoint<TSpec, TContext> {
  const proxy: LegacyExtensionPoint<TSpec, TContext> = {
    [LEGACY_EXTENSION_POINT]: true,
    get descriptor() {
      return resolve().descriptor;
    },
    contribute: (input) => resolve().contribute(input),
    list: (context, onError) => resolve().list(context, onError),
    resolved: (context, onError) => resolve().resolved(context, onError),
    find: (id) => resolve().find(id),
    subscribe: (listener) => resolve().subscribe(listener),
    getSnapshot: () => resolve().getSnapshot(),
    dispose: () => resolve().dispose(),
  };
  return proxy;
}

export function isLegacyExtensionPoint<TSpec, TContext = unknown>(
  point: ExtensionPoint<TSpec, TContext>,
): point is LegacyExtensionPoint<TSpec, TContext> {
  return Reflect.get(point, LEGACY_EXTENSION_POINT) === true;
}
