/**
 * Runtime HTTP server port (`HttpServerAdapter`) separating transport binding
 * (`Bun.serve` on Bun, `node:http` fallback on Node) from the Web-Standard
 * `FetchWire` handler (`(Request, env) => Promise<Response>`).
 */

import { Readable } from 'node:stream';

export interface HttpConnEnv {
  readonly remoteAddress?: string;
  readonly encrypted?: boolean;
}

export type FetchRequestHandler = (req: Request, conn: HttpConnEnv) => Promise<Response> | Response;

export interface HttpServerHandle {
  readonly port: number;
  readonly host: string;
  readonly url: string;
  close(): Promise<void>;
}

export interface HttpServerAdapter {
  listen(opts: { host: string; port: number }, handler: FetchRequestHandler): Promise<HttpServerHandle>;
}

interface BunServerInstance {
  readonly port: number;
  stop(closeActiveConnections?: boolean): Promise<void>;
  requestIP(req: Request): { address?: string } | null;
}

interface BunServeGlobal {
  serve(options: {
    hostname: string;
    port: number;
    idleTimeout?: number;
    fetch(req: Request, server: BunServerInstance): Promise<Response> | Response;
  }): BunServerInstance;
}

function formatHttpUrl(host: string, port: number): string {
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${port}`;
}

/** Create an `HttpServerAdapter` backed by `Bun.serve` (`idleTimeout: 0` for SSE streams). */
export function createBunHttpServer(
  bun: BunServeGlobal | undefined = (globalThis as { Bun?: BunServeGlobal }).Bun,
): HttpServerAdapter {
  return {
    async listen({ host, port }, handler): Promise<HttpServerHandle> {
      if (!bun || typeof bun.serve !== 'function') {
        throw new Error('Bun.serve is unavailable in the current runtime');
      }

      let server: BunServerInstance;
      try {
        server = bun.serve({
          hostname: host,
          port,
          // Keep idle SSE streams (`/api/events`, `/api/logs/stream`) open past Bun's 10s default.
          idleTimeout: 0,
          fetch(req, srv) {
            const addr = srv.requestIP(req)?.address;
            return handler(req, {
              ...(addr ? { remoteAddress: addr } : {}),
            });
          },
        });
      } catch (error) {
        const err = error as { code?: string };
        if (err.code === 'EADDRINUSE') {
          throw new Error(`port ${port} is already in use — pass --port <n>`);
        }
        throw error;
      }

      const actualPort = server.port;
      let closing: Promise<void> | null = null;
      return {
        host,
        port: actualPort,
        url: formatHttpUrl(host, actualPort),
        close(): Promise<void> {
          closing ??= server.stop(true);
          return closing;
        },
      };
    },
  };
}

/** Create a Node `node:http` `HttpServerAdapter` adapting `IncomingMessage`/`ServerResponse` to Web `Request`/`Response`. */
export function createNodeHttpServer(): HttpServerAdapter {
  return {
    async listen({ host, port }, handler): Promise<HttpServerHandle> {
      const { createServer } = await import('node:http');

      const server = createServer(async (req, res) => {
        const ac = new AbortController();
        res.once('close', () => {
          if (!res.writableEnded) ac.abort();
        });

        try {
          const headers = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) headers.append(key, item);
            } else {
              headers.set(key, value);
            }
          }

          const method = req.method ?? 'GET';
          const hasBody = method !== 'GET' && method !== 'HEAD';
          const originHost = req.headers.host ?? `${host}:${port}`;
          const socketEncrypted = (req.socket as { encrypted?: boolean } | undefined)?.encrypted === true;
          const scheme = socketEncrypted ? 'https' : 'http';
          const url = `${scheme}://${originHost}${req.url ?? '/'}`;

          const requestInit: RequestInit & { duplex?: 'half' } = {
            method,
            headers,
            signal: ac.signal,
            ...(hasBody ? { body: Readable.toWeb(req) as BodyInit, duplex: 'half' } : {}),
          };
          const webReq = new Request(url, requestInit);
          const remoteAddress = req.socket?.remoteAddress;
          const webRes = await handler(webReq, {
            ...(remoteAddress ? { remoteAddress } : {}),
            encrypted: socketEncrypted,
          });

          if (res.writableEnded || res.destroyed) return;
          const outHeaders: Record<string, string | string[]> = {};
          webRes.headers.forEach((value, key) => {
            if (key.toLowerCase() !== 'set-cookie') outHeaders[key] = value;
          });
          const setCookies =
            typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
          if (setCookies.length > 0) outHeaders['set-cookie'] = setCookies;
          res.writeHead(webRes.status, outHeaders);

          if (!webRes.body || method === 'HEAD') {
            res.end();
            return;
          }
          const reader = webRes.body.getReader();
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (res.destroyed) {
                await reader.cancel().catch(() => {});
                break;
              }
              if (!res.write(value)) {
                await new Promise<void>((resolveDrain) => {
                  res.once('drain', resolveDrain);
                  res.once('close', resolveDrain);
                });
              }
            }
          } finally {
            reader.releaseLock();
            if (!res.writableEnded) res.end();
          }
        } catch {
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          }
          if (!res.writableEnded && !res.destroyed) res.end('internal server error');
        }
      });

      await new Promise<void>((ok, fail) => {
        const onError = (error: NodeJS.ErrnoException): void => {
          server.off('error', onError);
          fail(
            error.code === 'EADDRINUSE'
              ? new Error(`port ${port} is already in use — pass --port <n>`)
              : error,
          );
        };
        server.once('error', onError);
        server.listen(port, host, () => {
          server.off('error', onError);
          ok();
        });
      });

      const address = server.address();
      const actualPort = typeof address === 'object' && address !== null ? address.port : port;
      let closing: Promise<void> | null = null;
      return {
        host,
        port: actualPort,
        url: formatHttpUrl(host, actualPort),
        close(): Promise<void> {
          closing ??= new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          });
          return closing;
        },
      };
    },
  };
}

/** Pick the active runtime's default `HttpServerAdapter` (`Bun.serve` on Bun, `node:http` on Node). */
export function createDefaultHttpServerAdapter(
  isBun = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined',
): HttpServerAdapter {
  return isBun ? createBunHttpServer() : createNodeHttpServer();
}
