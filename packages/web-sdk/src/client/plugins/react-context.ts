/**
 * React bindings for the client plugin SDK. Kept out of `@dirijen/web-sdk/client`
 * so the headless entrypoint stays component-free; import from
 * `@dirijen/web-sdk/client/plugins/react` when rendering plugin UI.
 */

import { createContext, createElement, type ReactNode, useContext } from 'react';
import type { ClientPluginSdk } from './context.ts';

const PluginContext = createContext<ClientPluginSdk | null>(null);

export function PluginProvider({ sdk, children }: { sdk: ClientPluginSdk; children: ReactNode }) {
  return createElement(PluginContext.Provider, { value: sdk }, children);
}

export function usePluginContext(): ClientPluginSdk {
  const sdk = useContext(PluginContext);
  if (sdk === null) throw new Error('usePluginContext must be used inside <PluginProvider>');
  return sdk;
}
