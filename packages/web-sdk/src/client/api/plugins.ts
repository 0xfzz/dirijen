import type { PluginAutoMode } from '../../contracts/plugin-auto.ts';
import type { PluginAgentToolsResponse } from '../../contracts/plugin-mentions.ts';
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
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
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
import { pluginAgentModeDecoder, pluginAgentToolsDecoder } from '../runtime/wire-feature-schemas.ts';
import { type ApiCallRequest, apiCall, invokeWireCall } from './call.ts';

/** Interface-C port for `/api/plugins/*` control-plane operations. */
export interface PluginsApi {
  list(opts?: { status?: string }): Promise<PluginListResponse>;
  /** @deprecated Prefer the unambiguous `pluginBootstrap` name on `WireClient`. */
  bootstrap(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
  pluginBootstrap?(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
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
  agentToolsPlugins?(): Promise<PluginAgentToolsResponse>;
  /** Switch a plugin between needing a mention and Auto; refused (409) when another Auto plugin holds its job. */
  setAgentMode?(
    id: string,
    mode: PluginAutoMode,
  ): Promise<{ readonly id: string; readonly mode: PluginAutoMode }>;
}

/** `createPluginsApi` always exposes the explicit bootstrap alias as well. */
export interface PluginsApiWithBootstrap extends PluginsApi {
  pluginBootstrap(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
}

/** Narrow settings mutation port consumed by `sdk.settings`. */
export type PluginSettingsPort = Pick<PluginsApi, 'saveSettings'>;

/** Narrow remote KV port consumed by `sdk.storage`. */
export type PluginKvPort = Required<Pick<PluginsApi, 'kvGet' | 'kvSet' | 'kvDelete'>>;

type RequestFn = <T = unknown>(request: ApiCallRequest<T>) => Promise<T>;

function bindMethod<T extends (...args: never[]) => unknown>(owner: object, method: T): T {
  return method.bind(owner) as T;
}

/** Pick the settings-writing slice from a WireClient/PluginsApi-shaped object. */
export function pickPluginSettingsPort(client: unknown): PluginSettingsPort | undefined {
  if (typeof client !== 'object' || client === null) return undefined;
  const saveSettings = Reflect.get(client, 'saveSettings');
  if (typeof saveSettings !== 'function') return undefined;
  return { saveSettings: bindMethod(client, saveSettings as PluginSettingsPort['saveSettings']) };
}

/** Pick the narrow KV slice from a WireClient/PluginsApi-shaped object. */
export function pickPluginKvPort(client: unknown): PluginKvPort | undefined {
  if (typeof client !== 'object' || client === null) return undefined;
  const kvGet = Reflect.get(client, 'kvGet');
  const kvSet = Reflect.get(client, 'kvSet');
  const kvDelete = Reflect.get(client, 'kvDelete');
  if (typeof kvGet !== 'function' || typeof kvSet !== 'function' || typeof kvDelete !== 'function') {
    return undefined;
  }
  return Object.freeze({
    kvGet: bindMethod(client, kvGet as PluginKvPort['kvGet']),
    kvSet: bindMethod(client, kvSet as PluginKvPort['kvSet']),
    kvDelete: bindMethod(client, kvDelete as PluginKvPort['kvDelete']),
  });
}

function createPluginsOperations(request: RequestFn): PluginsApiWithBootstrap {
  const pluginBootstrap = (opts: { safeMode?: boolean } = {}) =>
    request({
      method: 'GET',
      path: '/api/plugins/bootstrap',
      query: { safeMode: opts.safeMode ? 1 : undefined },
      decode: pluginBootstrapDecoder,
    });
  return {
    list: (opts = {}) =>
      request({
        method: 'GET',
        path: '/api/plugins',
        query: { status: opts.status },
        decode: pluginListDecoder,
      }),
    bootstrap: pluginBootstrap,
    pluginBootstrap,
    enable: (id) =>
      request({
        method: 'POST',
        path: `/api/plugins/${enc(id)}/enable`,
        decode: pluginToggleDecoder,
      }),
    disable: (id) =>
      request({
        method: 'POST',
        path: `/api/plugins/${enc(id)}/disable`,
        decode: pluginToggleDecoder,
      }),
    reorder: (order) =>
      request({
        method: 'POST',
        path: '/api/plugins/reorder',
        body: { order },
        decode: pluginReorderDecoder,
      }),
    saveSettings: (id, settings) =>
      request({
        method: 'PATCH',
        path: `/api/plugins/${enc(id)}/settings`,
        body: { settings },
        decode: pluginSettingsDecoder,
      }),
    previewInstall: (body) =>
      request({
        method: 'POST',
        path: '/api/plugins/install',
        body: { ...body, preview: true },
        decode: pluginInstallPreviewDecoder,
      }),
    install: (body) =>
      request({
        method: 'POST',
        path: '/api/plugins/install',
        body: { ...body, preview: false },
        decode: pluginInstallDecoder,
      }),
    uninstall: (id) =>
      request({
        method: 'DELETE',
        path: `/api/plugins/${enc(id)}`,
        decode: decodeVoid,
      }),
    kvGet: (id, opts = {}) =>
      request({
        method: 'GET',
        path: `/api/plugins/${enc(id)}/kv`,
        query: { scope: opts.scope, key: opts.key },
        decode: pluginKvGetDecoder,
      }),
    kvSet: (id, body) =>
      request({
        method: 'PUT',
        path: `/api/plugins/${enc(id)}/kv`,
        body,
        decode: pluginKvPutDecoder,
      }),
    kvDelete: (id, opts) =>
      request({
        method: 'DELETE',
        path: `/api/plugins/${enc(id)}/kv`,
        query: { scope: opts.scope, key: opts.key },
        decode: pluginKvDeleteDecoder,
      }),
    agentToolsPlugins: () =>
      request({
        method: 'GET',
        path: '/api/plugins/agent-tools',
        decode: pluginAgentToolsDecoder,
      }),
    setAgentMode: (id, mode) =>
      request({
        method: 'PUT',
        path: `/api/plugins/${enc(id)}/agent-mode`,
        body: { mode },
        decode: pluginAgentModeDecoder,
      }),
  };
}

/** Build the full plugin control-plane port from a transport. */
export function createPluginsApi(transport: HttpTransport): PluginsApiWithBootstrap {
  return createPluginsOperations(<T = unknown>(request: ApiCallRequest<T>) => apiCall(transport, request));
}

/**
 * @deprecated Transitional adapter for legacy callers/mocks that only provide
 * the old positional `call` function. New code must inject `PluginsApi`/narrow
 * ports directly; all plugin route literals stay centralized in this module.
 */
export function createPluginsApiFromCall(call: unknown): PluginsApiWithBootstrap {
  return createPluginsOperations(
    <T = unknown>(request: ApiCallRequest<T>) => invokeWireCall(call, request) as Promise<T>,
  );
}
