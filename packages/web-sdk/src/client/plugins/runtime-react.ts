/**
 * React context bindings for `createClientRuntime()`. Kept separate from the
 * headless `runtime.ts` so `@dirijen/web-sdk/client` stays React-free.
 *
 * `useClientRuntime()` falls back to the installed default runtime during the
 * migration so un-provider'd SSR/test renders keep working; hosts wrap the app
 * in `<ClientRuntimeProvider runtime={runtime}>`.
 */

import { createContext, createElement, type ReactNode, useContext } from 'react';
import type { ExtensionPoint } from '../../shared/extension-registry.ts';
import { isLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import { resolveClientRuntime } from './react-bindings-policy.ts';
import type { ClientRuntime } from './runtime.ts';

export const ClientRuntimeContext = createContext<ClientRuntime | null>(null);

export function ClientRuntimeProvider({
  runtime,
  children,
}: {
  readonly runtime: ClientRuntime;
  readonly children?: ReactNode;
}) {
  return createElement(ClientRuntimeContext.Provider, { value: runtime }, children);
}

/** The enclosing runtime, or `null` outside any provider. */
export function useOptionalClientRuntime(): ClientRuntime | null {
  return useContext(ClientRuntimeContext);
}

/**
 * The enclosing runtime, falling back to the temporary legacy default when no
 * provider is mounted (migration compatibility for SSR/tests).
 */
export function useClientRuntime(): ClientRuntime {
  return resolveClientRuntime(useOptionalClientRuntime(), getDefaultClientRuntime());
}

/**
 * Resolve a legacy module-level extension-point proxy against the active
 * runtime's catalog. Non-legacy custom points are returned unchanged.
 */
export function resolveRuntimeExtensionPoint<TSpec, TContext>(
  runtime: ClientRuntime,
  point: ExtensionPoint<TSpec, TContext>,
): ExtensionPoint<TSpec, TContext> {
  if (!isLegacyExtensionPoint(point)) return point;
  const resolved = runtime.extensions.getPoint<TSpec, TContext>(point.descriptor.id);
  return resolved ?? point;
}
