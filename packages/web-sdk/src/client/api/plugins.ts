import type {
  PluginBootstrapResponse,
  PluginInstallBody,
  PluginInstallPreviewResponse,
  PluginInstallResponse,
  PluginKvGetResponse,
  PluginKvPutBody,
  PluginKvPutResponse,
  PluginKvScopeKey,
  PluginListResponse,
  PluginReorderResponse,
  PluginSettingsResponse,
  PluginToggleResponse,
} from '../../contracts/plugins.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';
import {
  pluginBootstrapDecoder,
  pluginInstallDecoder,
  pluginInstallPreviewDecoder,
  pluginKvDeleteDecoder,
  pluginKvGetDecoder,
  pluginKvPutDecoder,
  pluginListDecoder,
  pluginReorderDecoder,
  pluginSettingsDecoder,
  pluginToggleDecoder,
} from '../runtime/wire-domain-schemas.ts';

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
  kvGet?(
    id: string,
    opts?: { readonly scope?: PluginKvScopeKey; readonly key?: string },
  ): Promise<PluginKvGetResponse<unknown>>;
  kvSet?(id: string, body: PluginKvPutBody<unknown>): Promise<PluginKvPutResponse<unknown>>;
  kvDelete?(
    id: string,
    opts: { readonly scope?: PluginKvScopeKey; readonly key: string },
  ): Promise<{ readonly deleted: boolean }>;
}

export function createPluginsApi(transport: HttpTransport): PluginsApi {
  return {
    list: (opts = {}) =>
      transport.call('GET', `/api/plugins${query({ status: opts.status })}`, undefined, undefined, {
        decode: pluginListDecoder,
      }),
    bootstrap: (opts = {}) =>
      transport.call(
        'GET',
        `/api/plugins/bootstrap${opts.safeMode ? '?safeMode=1' : ''}`,
        undefined,
        undefined,
        {
          decode: pluginBootstrapDecoder,
        },
      ),
    enable: (id) =>
      transport.call('POST', `/api/plugins/${enc(id)}/enable`, undefined, undefined, {
        decode: pluginToggleDecoder,
      }),
    disable: (id) =>
      transport.call('POST', `/api/plugins/${enc(id)}/disable`, undefined, undefined, {
        decode: pluginToggleDecoder,
      }),
    reorder: (order) =>
      transport.call('POST', '/api/plugins/reorder', { order }, undefined, {
        decode: pluginReorderDecoder,
      }),
    saveSettings: (id, settings) =>
      transport.call('PATCH', `/api/plugins/${enc(id)}/settings`, { settings }, undefined, {
        decode: pluginSettingsDecoder,
      }),
    previewInstall: (body) =>
      transport.call('POST', '/api/plugins/install', { ...body, preview: true }, undefined, {
        decode: pluginInstallPreviewDecoder,
      }),
    install: (body) =>
      transport.call('POST', '/api/plugins/install', { ...body, preview: false }, undefined, {
        decode: pluginInstallDecoder,
      }),
    uninstall: (id) =>
      transport.call('DELETE', `/api/plugins/${enc(id)}`, undefined, undefined, { decode: decodeVoid }),
    kvGet: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/plugins/${enc(id)}/kv${query({ scope: opts.scope, key: opts.key })}`,
        undefined,
        undefined,
        {
          decode: pluginKvGetDecoder,
        },
      ),
    kvSet: (id, body) =>
      transport.call('PUT', `/api/plugins/${enc(id)}/kv`, body, undefined, {
        decode: pluginKvPutDecoder,
      }),
    kvDelete: (id, opts) =>
      transport.call(
        'DELETE',
        `/api/plugins/${enc(id)}/kv${query({ scope: opts.scope, key: opts.key })}`,
        undefined,
        undefined,
        { decode: pluginKvDeleteDecoder },
      ),
  };
}
