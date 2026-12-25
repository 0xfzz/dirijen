/**
 * Injectable file fetch port for previewers. When an app client is present it
 * routes GETs through the SDK's authenticated binary stream (shared auth,
 * refresh, base URL and error shaping); standalone tests can inject a fake
 * port directly or via `FileFetchProvider`.
 */

import type { WireClient } from '@dirijen/web-sdk/client';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { useOptionalApp } from '../../hooks/app-context.tsx';

export interface FileFetchRequest {
  readonly url: string;
  readonly signal?: AbortSignal | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface FileFetchPort {
  load(request: FileFetchRequest): Promise<Response>;
}

export function createBrowserFileFetchPort(fetchImpl?: typeof fetch): FileFetchPort {
  return {
    async load(request) {
      const impl = fetchImpl ?? globalThis.fetch;
      if (typeof impl !== 'function') throw new Error('No fetch transport available.');
      return impl(request.url, {
        credentials: 'same-origin',
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        ...(request.headers !== undefined ? { headers: request.headers } : {}),
      });
    },
  };
}

const DEFAULT_BROWSER_PORT = createBrowserFileFetchPort();

/** Adapt the SDK transport's authenticated binary stream into a preview fetch port. */
export function createClientFileFetchPort(
  client: Pick<WireClient, 'baseUrl' | 'openBinaryStream'>,
): FileFetchPort {
  return {
    async load(request) {
      if (client.openBinaryStream === undefined) {
        return DEFAULT_BROWSER_PORT.load(request);
      }
      const path =
        client.baseUrl !== '' && request.url.startsWith(client.baseUrl)
          ? request.url.slice(client.baseUrl.length) || '/'
          : request.url;
      return client.openBinaryStream(path, {
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
        ...(request.headers !== undefined ? { headers: request.headers } : {}),
      });
    },
  };
}

const FileFetchContext = createContext<FileFetchPort | null>(null);

export function FileFetchProvider({
  port,
  children,
}: {
  readonly port: FileFetchPort;
  readonly children: ReactNode;
}) {
  return <FileFetchContext.Provider value={port}>{children}</FileFetchContext.Provider>;
}

export function useFileFetchPort(explicit?: FileFetchPort): FileFetchPort {
  const app = useOptionalApp();
  const scoped = useContext(FileFetchContext);
  const clientPort = useMemo(
    () =>
      app !== null && typeof app.client.openBinaryStream === 'function'
        ? createClientFileFetchPort(app.client)
        : null,
    [app],
  );
  return explicit ?? scoped ?? clientPort ?? DEFAULT_BROWSER_PORT;
}
