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
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';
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
    adapters: () =>
      transport.call('GET', '/api/adapters', undefined, undefined, { decode: adaptersListDecoder }),
    adapter: (id) =>
      transport.call('GET', `/api/adapters/${enc(id)}`, undefined, undefined, { decode: adapterDecoder }),
    adapterModels: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/adapters/${enc(id)}/models${query({ refresh: opts.refresh })}`,
        undefined,
        undefined,
        { decode: adapterModelsDecoder },
      ),
    adapterQuota: (id) =>
      transport.call('GET', `/api/adapters/${enc(id)}/quota`, undefined, undefined, {
        decode: adapterQuotaDecoder,
      }),
    adapterNative: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/adapters/${enc(id)}/native${query({ cwd: opts.cwd })}`,
        undefined,
        undefined,
        { decode: adapterNativeDecoder },
      ),
    adapterCommands: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/adapters/${enc(id)}/commands${query({ cwd: opts.cwd })}`,
        undefined,
        undefined,
        { decode: adapterCommandsDecoder },
      ),
    adapterMcpServers: (id, opts = {}) =>
      transport.call('GET', `/api/adapters/${enc(id)}/mcp${query({ cwd: opts.cwd })}`, undefined, undefined, {
        decode: adapterMcpServersDecoder,
      }),
    adapterLogin: (id) =>
      transport.call('POST', `/api/adapters/${enc(id)}/login`, undefined, undefined, {
        decode: loginResultDecoder,
      }),

    managedAdapters: () =>
      transport.call('GET', '/api/adapters/catalog', undefined, undefined, { decode: adapterCatalogDecoder }),
    previewAdapter: (body) =>
      transport.call('POST', '/api/adapters/install', { ...body, preview: true }, undefined, {
        decode: adapterInstallPreviewDecoder,
      }),
    installAdapter: (body) =>
      transport.call('POST', '/api/adapters/install', body, undefined, {
        decode: adapterInstallResponseDecoder,
      }),
    enableAdapter: (id) =>
      transport.call('POST', `/api/adapters/${enc(id)}/enable`, undefined, undefined, {
        decode: adapterToggleDecoder,
      }),
    disableAdapter: (id, opts = {}) =>
      transport.call(
        'POST',
        `/api/adapters/${enc(id)}/disable${query({ force: opts.force })}`,
        undefined,
        undefined,
        { decode: adapterToggleDecoder },
      ),
    reloadAdapter: (id) =>
      transport.call('POST', `/api/adapters/${enc(id)}/reload`, undefined, undefined, {
        decode: adapterToggleDecoder,
      }),
    probeAdapter: (id) =>
      transport.call('POST', `/api/adapters/${enc(id)}/probe`, undefined, undefined, {
        decode: adapterToggleDecoder,
      }),
    updateAdapterSettings: (id, settings) =>
      transport.call('PATCH', `/api/adapters/${enc(id)}/settings`, { settings }, undefined, {
        decode: adapterToggleDecoder,
      }),
    uninstallAdapter: (id) =>
      transport.call('DELETE', `/api/adapters/${enc(id)}`, undefined, undefined, { decode: removedDecoder }),
    adapterIntegrations: (opts = {}) =>
      transport.call('GET', `/api/adapters/integrations${query({ cwd: opts.cwd })}`, undefined, undefined, {
        decode: adapterIntegrationsDecoder,
      }),
    installAdapterIntegrations: (body = {}) =>
      transport.call('POST', '/api/adapters/integrations/install', body, undefined, {
        decode: adapterIntegrationInstallDecoder,
      }),
  };
}
