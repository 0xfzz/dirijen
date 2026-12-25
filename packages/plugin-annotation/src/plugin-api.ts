/**
 * Thin client API wrapper shared by annotation-enabled plugins. Derives the
 * plugin route prefix from one id and fails consistently when a host omits the
 * plugin API port.
 */
import { usePluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import { useMemo } from 'react';
import { pluginApiBase } from './plugin-runtime.ts';

export type PluginApiCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export type PluginOpenStream = (path: string, init: { readonly signal: AbortSignal }) => Promise<Response>;

export interface PluginSdkApiPort {
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
  openStream?: PluginOpenStream | undefined;
}

export interface PluginApiHandle {
  readonly pluginId: string;
  readonly apiBase: string;
  readonly apiCall: PluginApiCall;
  readonly openStream: PluginOpenStream | undefined;
}

/** Build a plugin API handle from an optional host API port (pure/testable). */
export function createPluginApi(pluginId: string, api: PluginSdkApiPort | undefined): PluginApiHandle {
  const apiBase = pluginApiBase(pluginId);
  const apiCall: PluginApiCall = <T>(method: string, path: string, body?: unknown): Promise<T> => {
    if (api === undefined) return Promise.reject(new Error('Plugin API is unavailable in this host.'));
    return api.call<T>(method, path, body);
  };
  return { pluginId, apiBase, apiCall, openStream: api?.openStream };
}

/** React hook returning the stable API handle for the enclosing plugin. */
export function usePluginApi(pluginId: string): PluginApiHandle {
  const sdk = usePluginSdk();
  return useMemo(() => createPluginApi(pluginId, sdk.api), [pluginId, sdk]);
}
