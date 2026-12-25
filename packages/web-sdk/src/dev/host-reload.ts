import { pluginApiBase } from '../plugins/plugin-paths.ts';
import type { HostReloadPort } from './ports.ts';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Default host reload adapter: the dev tooling's explicit HTTP boundary.
 * Production host HTTP serving remains behind `HttpServerAdapter` (`Bun.serve`)
 * in `@dirijen/web`; tests inject a fake `HostReloadPort` instead of touching
 * the ambient network.
 */
export function createFetchHostReloadPort(fetchImpl?: FetchLike): HostReloadPort {
  const doFetch: FetchLike = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  return {
    async reload({ serverUrl, pluginId }) {
      const base = serverUrl.replace(/\/+$/, '');
      await doFetch(`${base}${pluginApiBase(pluginId)}/reload`, { method: 'POST' });
    },
  };
}
