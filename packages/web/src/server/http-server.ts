/**
 * HTTP server port (`HttpServerAdapter`) separating `Bun.serve` transport
 * binding from the Web-Standard `FetchWire` handler
 * (`(Request, env) => Promise<Response>`).
 */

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

/** Create the default `HttpServerAdapter` backed by `Bun.serve`. */
export function createDefaultHttpServerAdapter(): HttpServerAdapter {
  return createBunHttpServer();
}
