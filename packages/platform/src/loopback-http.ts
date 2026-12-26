/**
 * Loopback HTTP server binding for host-only RPC bridges.
 *
 * Keeps Node/Bun HTTP transports inside `@dirijen/platform` so domain packages
 * (`@dirijen/coordination`) never import `node:http` or `Bun.serve` directly.
 * The handler sees a small transport-neutral request with a streaming body and
 * an AbortSignal that fires when the client disconnects before the response
 * finishes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

export interface LoopbackHttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  /** Raw request body chunks; stop iterating to stop reading. */
  readonly body: AsyncIterable<Uint8Array>;
  /** Aborts when the client closes/cancels before the response is sent. */
  readonly signal: AbortSignal;
}

export interface LoopbackHttpResponse {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

export type LoopbackHttpHandler = (
  request: LoopbackHttpRequest,
) => Promise<LoopbackHttpResponse> | LoopbackHttpResponse;

export interface LoopbackHttpServerOptions {
  /** Bind address; defaults to `127.0.0.1`. Passed verbatim to `listen`. */
  readonly host?: string;
  /** Bind port; `0` selects an ephemeral port (default). */
  readonly port?: number;
  readonly handler: LoopbackHttpHandler;
}

export interface LoopbackHttpServerHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

function formatHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

async function* chunks(req: IncomingMessage): AsyncIterable<Uint8Array> {
  for await (const chunk of req) {
    if (chunk instanceof Uint8Array) {
      yield chunk;
      continue;
    }
    if (typeof chunk === 'string') {
      yield new TextEncoder().encode(chunk);
      continue;
    }
    yield new Uint8Array(chunk as ArrayBufferLike);
  }
}

function buildHeaders(raw: IncomingMessage['headers']): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.append(name, value);
    }
  }
  return headers;
}

/**
 * Start a loopback HTTP server and resolve once the listener is bound.
 * Closing is idempotent and destroys live sockets so shutdown cannot hang on
 * keep-alive or in-flight bridge waits.
 */
export function startLoopbackHttpServer(
  options: LoopbackHttpServerOptions,
): Promise<LoopbackHttpServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 0;
  const sockets = new Set<Socket>();
  let actualPort = requestedPort;

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const controller = new AbortController();
    const abortIfIncomplete = (): void => {
      if (!res.writableEnded) controller.abort();
    };
    req.on('aborted', abortIfIncomplete);
    res.on('close', abortIfIncomplete);

    const url = `http://${formatHost(host)}:${actualPort}${req.url ?? '/'}`;
    let completed = false;
    Promise.resolve()
      .then(() =>
        options.handler({
          method: req.method ?? 'GET',
          url,
          headers: buildHeaders(req.headers),
          body: chunks(req),
          signal: controller.signal,
        }),
      )
      .then((response) => {
        completed = true;
        if (res.writableEnded || res.destroyed) return;
        const status = response.status ?? 200;
        const headers: Record<string, string> = { ...(response.headers ?? {}) };
        res.writeHead(status, headers);
        res.end(response.body ?? '');
      })
      .catch(() => {
        completed = true;
        if (res.writableEnded || res.destroyed) return;
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
        }
        res.end(
          JSON.stringify({
            ok: false,
            error: { code: 'INVALID_STATE', message: 'internal bridge error' },
          }),
        );
      })
      .finally(() => {
        if (!completed) res.destroy();
      });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return new Promise<LoopbackHttpServerHandle>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      const address = server.address();
      if (address !== null && typeof address === 'object') actualPort = address.port;
      let closing: Promise<void> | null = null;
      resolve({
        host,
        port: actualPort,
        url: `http://${formatHost(host)}:${actualPort}`,
        close(): Promise<void> {
          closing ??= new Promise<void>((done) => {
            for (const socket of [...sockets]) socket.destroy();
            sockets.clear();
            server.close(() => done());
          });
          return closing;
        },
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, host);
  });
}
