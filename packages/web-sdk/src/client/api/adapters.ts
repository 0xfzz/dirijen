import type {
  AdapterCatalogResponse,
  AdapterGetResponse,
  AdapterInstallPreview,
  AdapterInstallRequest,
  AdapterInstallResponse,
  AdapterIntegrationInstallRequest,
  AdapterIntegrationInstallResponse,
  AdapterIntegrationsResponse,
  AdapterModelsResponse,
  AdapterNativeResponse,
  AdapterQuotaResponse,
  AdaptersListResponse,
  AdapterToggleResponse,
  CommandsResponse,
  LoginResponse,
  McpStatusResponse,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import {
  adapterCatalogDecoder,
  adapterCommandsDecoder,
  adapterDecoder,
  adapterInstallPreviewDecoder,
  adapterInstallResponseDecoder,
  adapterIntegrationInstallDecoder,
  adapterIntegrationsDecoder,
  adapterMcpServersDecoder,
  adapterModelsDecoder,
  adapterNativeDecoder,
  adapterQuotaDecoder,
  adaptersListDecoder,
  adapterToggleDecoder,
  loginResultDecoder,
  removedDecoder,
} from '../runtime/wire-domain-schemas.ts';
import { apiCall } from './call.ts';

/**
 * The adapter port (interface C).
 *
 * Read methods answer "what can this harness do"; the control-plane methods
 * answer "what harnesses does this host have, and how do I change that". Both
 * live on one port because both address the same resource, and a host that does
 * not implement the control plane simply omits it.
 */
export interface AdapterApi {
  adapters(): Promise<AdaptersListResponse>;
  adapter(id: string): Promise<AdapterGetResponse>;
  adapterModels(id: string, opts?: { refresh?: boolean }): Promise<AdapterModelsResponse>;
  /** Quota windows reported without running a turn (`[]` = not reported). */
  adapterQuota(id: string): Promise<AdapterQuotaResponse>;
  adapterNative(id: string, opts?: { cwd?: string }): Promise<AdapterNativeResponse>;
  adapterCommands(id: string, opts?: { cwd?: string }): Promise<CommandsResponse>;
  adapterMcpServers(id: string, opts?: { cwd?: string }): Promise<McpStatusResponse>;
  adapterLogin(id: string): Promise<LoginResponse>;

  /** Every managed harness: installed, disabled, or failed. */
  managedAdapters(): Promise<AdapterCatalogResponse>;
  /** Validate a path/package and probe it, without installing. */
  previewAdapter(body: AdapterInstallRequest): Promise<AdapterInstallPreview>;
  installAdapter(body: AdapterInstallRequest): Promise<AdapterInstallResponse>;
  enableAdapter(id: string): Promise<AdapterToggleResponse>;
  disableAdapter(id: string, opts?: { force?: boolean }): Promise<AdapterToggleResponse>;
  /** Re-load the wrapper from disk (hot-reload after editing its code or icons). */
  reloadAdapter(id: string): Promise<AdapterToggleResponse>;
  /** Re-probe the harness binary and credentials. */
  probeAdapter(id: string): Promise<AdapterToggleResponse>;
  updateAdapterSettings(id: string, settings: Record<string, unknown>): Promise<AdapterToggleResponse>;
  uninstallAdapter(id: string): Promise<{ removed: boolean }>;
  /** Built-in host integrations and each harness's installed/configured status. */
  adapterIntegrations(opts?: { cwd?: string }): Promise<AdapterIntegrationsResponse>;
  /** Install built-in integrations into one or all harnesses' user-level config. */
  installAdapterIntegrations(
    body?: AdapterIntegrationInstallRequest,
  ): Promise<AdapterIntegrationInstallResponse>;
}

export function createAdapterApi(transport: HttpTransport): AdapterApi {
  return {
    adapters: () => apiCall(transport, { method: 'GET', path: '/api/adapters', decode: adaptersListDecoder }),
    adapter: (id) =>
      apiCall(transport, { method: 'GET', path: `/api/adapters/${enc(id)}`, decode: adapterDecoder }),
    adapterModels: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/adapters/${enc(id)}/models`,
        query: { refresh: opts.refresh },
        decode: adapterModelsDecoder,
      }),
    adapterQuota: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/adapters/${enc(id)}/quota`,
        decode: adapterQuotaDecoder,
      }),
    adapterNative: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/adapters/${enc(id)}/native`,
        query: { cwd: opts.cwd },
        decode: adapterNativeDecoder,
      }),
    adapterCommands: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/adapters/${enc(id)}/commands`,
        query: { cwd: opts.cwd },
        decode: adapterCommandsDecoder,
      }),
    adapterMcpServers: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/adapters/${enc(id)}/mcp`,
        query: { cwd: opts.cwd },
        decode: adapterMcpServersDecoder,
      }),
    adapterLogin: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/adapters/${enc(id)}/login`,
        decode: loginResultDecoder,
      }),

    managedAdapters: () =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/adapters/catalog',
        decode: adapterCatalogDecoder,
      }),
    previewAdapter: (body) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/adapters/install',
        body: { ...body, preview: true },
        decode: adapterInstallPreviewDecoder,
      }),
    installAdapter: (body) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/adapters/install',
        body,
        decode: adapterInstallResponseDecoder,
      }),
    enableAdapter: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/adapters/${enc(id)}/enable`,
        decode: adapterToggleDecoder,
      }),
    disableAdapter: (id, opts = {}) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/adapters/${enc(id)}/disable`,
        query: { force: opts.force },
        decode: adapterToggleDecoder,
      }),
    reloadAdapter: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/adapters/${enc(id)}/reload`,
        decode: adapterToggleDecoder,
      }),
    probeAdapter: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/adapters/${enc(id)}/probe`,
        decode: adapterToggleDecoder,
      }),
    updateAdapterSettings: (id, settings) =>
      apiCall(transport, {
        method: 'PATCH',
        path: `/api/adapters/${enc(id)}/settings`,
        body: { settings },
        decode: adapterToggleDecoder,
      }),
    uninstallAdapter: (id) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/adapters/${enc(id)}`,
        decode: removedDecoder,
      }),
    adapterIntegrations: (opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/adapters/integrations',
        query: { cwd: opts.cwd },
        decode: adapterIntegrationsDecoder,
      }),
    installAdapterIntegrations: (body = {}) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/adapters/integrations/install',
        body,
        decode: adapterIntegrationInstallDecoder,
      }),
  };
}
