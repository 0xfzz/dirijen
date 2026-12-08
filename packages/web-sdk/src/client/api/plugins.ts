import type {
  PluginBootstrapResponse,
  PluginInstallBody,
  PluginInstallPreviewResponse,
  PluginInstallResponse,
  PluginListResponse,
  PluginReorderResponse,
  PluginSettingsResponse,
  PluginToggleResponse,
} from '../../contracts/plugins.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

/** Interface-C port for `/api/plugins/*` control-plane operations. */
export interface PluginsApi {
  list(opts?: { status?: string }): Promise<PluginListResponse>;
  bootstrap(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
  enable(id: string): Promise<PluginToggleResponse>;
  disable(id: string): Promise<PluginToggleResponse>;
  reorder(order: readonly string[]): Promise<PluginReorderResponse>;
  saveSettings(id: string, settings: Record<string, unknown>): Promise<PluginSettingsResponse>;
  previewInstall(body: Omit<PluginInstallBody, 'preview'>): Promise<PluginInstallPreviewResponse>;
  install(body: Omit<PluginInstallBody, 'preview'>): Promise<PluginInstallResponse>;
  uninstall(id: string): Promise<void>;
}

export function createPluginsApi(transport: HttpTransport): PluginsApi {
  return {
    list: (opts = {}) => transport.call('GET', `/api/plugins${query({ status: opts.status })}`),
    bootstrap: (opts = {}) =>
      transport.call('GET', `/api/plugins/bootstrap${opts.safeMode ? '?safeMode=1' : ''}`),
    enable: (id) => transport.call('POST', `/api/plugins/${enc(id)}/enable`),
    disable: (id) => transport.call('POST', `/api/plugins/${enc(id)}/disable`),
    reorder: (order) => transport.call('POST', '/api/plugins/reorder', { order }),
    saveSettings: (id, settings) => transport.call('PATCH', `/api/plugins/${enc(id)}/settings`, { settings }),
    previewInstall: (body) => transport.call('POST', '/api/plugins/install', { ...body, preview: true }),
    install: (body) => transport.call('POST', '/api/plugins/install', { ...body, preview: false }),
    uninstall: (id) => transport.call('DELETE', `/api/plugins/${enc(id)}`),
  };
}
