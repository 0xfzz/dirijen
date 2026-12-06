import type {
  AdapterGetResponse,
  AdapterModelsResponse,
  AdapterNativeResponse,
  AdaptersListResponse,
  LoginResponse,
} from '@dirijen/web-sdk';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

export interface AdapterApi {
  adapters(): Promise<AdaptersListResponse>;
  adapter(id: string): Promise<AdapterGetResponse>;
  adapterModels(id: string, opts?: { refresh?: boolean }): Promise<AdapterModelsResponse>;
  adapterNative(id: string, opts?: { cwd?: string }): Promise<AdapterNativeResponse>;
  adapterLogin(id: string): Promise<LoginResponse>;
}

export function createAdapterApi(transport: HttpTransport): AdapterApi {
  return {
    adapters: () => transport.call('GET', '/api/adapters'),
    adapter: (id) => transport.call('GET', `/api/adapters/${enc(id)}`),
    adapterModels: (id, opts = {}) =>
      transport.call('GET', `/api/adapters/${enc(id)}/models${query({ refresh: opts.refresh })}`),
    adapterNative: (id, opts = {}) =>
      transport.call('GET', `/api/adapters/${enc(id)}/native${query({ cwd: opts.cwd })}`),
    adapterLogin: (id) => transport.call('POST', `/api/adapters/${enc(id)}/login`),
  };
}
