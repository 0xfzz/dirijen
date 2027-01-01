/**
 * NDJSON-over-local-socket broker server.
 */

import { createServer, type Server, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { type CoordinationFsPort, defaultCoordinationFs } from '../io-ports.ts';
import type { CoordService } from '../service.ts';
import type { MethodRegistry } from './dispatch.ts';
import { dispatchCoordRequest } from './dispatch.ts';
import { MAX_FRAME_BYTES, parseTcpEndpoint } from './types.ts';

export const DEFAULT_MAX_CONCURRENT_PER_SOCKET = 32;
export const DEFAULT_MAX_PENDING_PER_SOCKET = 32;

export interface CoordServerOptions {
  readonly service: CoordService;
  readonly endpoint: string;
  readonly transport?: 'unix' | 'pipe' | 'tcp';
  readonly now?: () => number;
  readonly onActivity?: () => void;
  readonly activeConnectionsChanged?: (count: number) => void;
  /** Optional method registry override; defaults to `service.methods`. */
  readonly methods?: MethodRegistry;
  /** Max request frame bytes accepted per socket. Default MAX_FRAME_BYTES (1 MiB). */
  readonly maxFrameBytes?: number;
  /** Max concurrently dispatched requests per connection. Default 32. */
  readonly maxConcurrentPerSocket?: number;
  /** Max request frames queued behind an active dispatch per socket. Default 32. */
  readonly maxPendingPerSocket?: number;
  /** Optional filesystem port override for socket cleanup/permissions; defaults to `defaultCoordinationFs`. */
  readonly fs?: CoordinationFsPort;
  /**
   * Remove an existing unix socket endpoint before listening (default true).
   * The host passes false after its own lock-protected stale-endpoint cleanup so
   * a live owner's socket is never clobbered.
   */
  readonly unlinkExistingEndpoint?: boolean;
}

export interface CoordServer {
  readonly endpoint: string;
  readonly transport: 'unix' | 'pipe' | 'tcp';
  readonly connectionCount: () => number;
  close(): Promise<void>;
}

export function createCoordServer(opts: CoordServerOptions): Promise<CoordServer> {
  const { service, endpoint } = opts;
  const fs = opts.fs ?? defaultCoordinationFs;
  const transport = opts.transport ?? (endpoint.startsWith('/') ? 'unix' : 'pipe');
  const now = opts.now ?? (() => Date.now());
  const sockets = new Set<Socket>();
  const activeFibers = new Set<Fiber.Fiber<void>>();
  const fibersBySocket = new Map<Socket, Set<Fiber.Fiber<void>>>();

  if (transport === 'unix' && opts.unlinkExistingEndpoint !== false) {
    try {
      fs.unlinkSync(endpoint);
    } catch {
      // No stale socket file (or it was not removable); listen will report real failures.
    }
  }

  const maxFrameBytes = Math.max(1, Math.floor(opts.maxFrameBytes ?? MAX_FRAME_BYTES));
  const maxConcurrentPerSocket = Math.max(
    1,
    Math.floor(opts.maxConcurrentPerSocket ?? DEFAULT_MAX_CONCURRENT_PER_SOCKET),
  );

  const maxPendingPerSocket = Math.max(
    0,
    Math.floor(opts.maxPendingPerSocket ?? DEFAULT_MAX_PENDING_PER_SOCKET),
  );

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    opts.activeConnectionsChanged?.(sockets.size);
    const disconnectController = new AbortController();
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let inFlight = 0;
    const pendingLines: string[] = [];
    const connectionFibers = new Set<Fiber.Fiber<void>>();
    fibersBySocket.set(socket, connectionFibers);

    const writeLine = (payload: string): void => {
      if (!socket.destroyed) socket.write(payload);
    };

    const drainLines = (): void => {
      while (inFlight < maxConcurrentPerSocket && pendingLines.length > 0 && !socket.destroyed) {
        const nextLine = pendingLines.shift();
        if (nextLine === undefined) break;
        inFlight += 1;
        let fiber: Fiber.Fiber<void>;
        fiber = Effect.runFork(
          Effect.promise(() => handleLine(socket, nextLine, disconnectController.signal)).pipe(
            Effect.catchCause((cause) => {
              if (!Cause.hasInterruptsOnly(cause)) {
                console.warn('[coordination] broker handler failed:', String(Cause.squash(cause)));
              }
              return Effect.void;
            }),
            Effect.ensuring(
              Effect.sync(() => {
                connectionFibers.delete(fiber);
                activeFibers.delete(fiber);
                inFlight -= 1;
                drainLines();
              }),
            ),
          ),
        );
        connectionFibers.add(fiber);
        activeFibers.add(fiber);
      }
    };

    socket.on('data', (chunk: Buffer | string) => {
      opts.onActivity?.();
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      const rejectTooLarge = (): void => {
        writeLine(
          `${JSON.stringify({ id: '', kind: 'err', code: 'CAP_EXCEEDED', message: `request frame exceeds ${maxFrameBytes} bytes` })}\n`,
        );
        socket.destroy();
      };
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) {
          if (Buffer.byteLength(buffer, 'utf8') > maxFrameBytes) rejectTooLarge();
          break;
        }
        const rawLine = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(rawLine, 'utf8') > maxFrameBytes) {
          rejectTooLarge();
          return;
        }
        const line = rawLine.trim();
        if (line === '') continue;
        if (pendingLines.length >= maxPendingPerSocket) {
          let id = '';
          try {
            const parsed: unknown = JSON.parse(line);
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
              const candidate = (parsed as Record<string, unknown>)['id'];
              if (typeof candidate === 'string') id = candidate;
            }
          } catch {
            // Queue overflow is the first observable protocol error for this frame.
          }
          writeLine(
            `${JSON.stringify({
              id,
              kind: 'err',
              code: 'CAP_EXCEEDED',
              message: `request queue exceeds ${maxPendingPerSocket} pending frames`,
            })}\n`,
          );
          continue;
        }
        pendingLines.push(line);
        drainLines();
      }
      drainLines();
    });
    const onDisconnect = (): void => {
      decoder.end();
      pendingLines.length = 0;
      disconnectController.abort();
      for (const fiber of connectionFibers) {
        fiber.interruptUnsafe();
        activeFibers.delete(fiber);
      }
      connectionFibers.clear();
      fibersBySocket.delete(socket);
      sockets.delete(socket);
      opts.activeConnectionsChanged?.(sockets.size);
    };
    socket.on('close', onDisconnect);
    socket.on('error', onDisconnect);
  });

  const handleLine = async (socket: Socket, line: string, signal: AbortSignal): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (!socket.destroyed) {
        socket.write(
          `${JSON.stringify({
            id: '',
            kind: 'err',
            code: 'INVALID_STATE',
            message: 'invalid JSON request frame',
          })}\n`,
        );
      }
      return;
    }
    const record =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    const id = typeof record['id'] === 'string' ? record['id'] : '';
    const auth = typeof record['auth'] === 'string' ? record['auth'] : '';
    const method = typeof record['method'] === 'string' ? record['method'] : '';
    const paramsRecord = record['params'];
    const params =
      typeof paramsRecord === 'object' && paramsRecord !== null && !Array.isArray(paramsRecord)
        ? (paramsRecord as Record<string, unknown>)
        : {};
    const response = await dispatchCoordRequest(
      service,
      { id, auth, method, params },
      now,
      signal,
      opts.methods,
    );
    if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`);
  };

  return new Promise<CoordServer>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      if (transport === 'unix') {
        try {
          fs.chmodSync(endpoint, 0o600);
        } catch {
          // Best-effort permissions; failure to chmod is surfaced by the host check.
        }
      }
      resolve({
        endpoint,
        transport,
        connectionCount: () => sockets.size,
        async close(): Promise<void> {
          for (const socket of [...sockets]) socket.destroy();
          sockets.clear();
          const fibers = [...activeFibers];
          for (const fiber of fibers) fiber.interruptUnsafe();
          await Promise.all(
            fibers.map((fiber) =>
              Effect.runPromise(Fiber.interrupt(fiber)).catch((error: unknown) => {
                console.warn('[coordination] broker fiber interrupt failed:', String(error));
              }),
            ),
          );
          activeFibers.clear();
          fibersBySocket.clear();
          await new Promise<void>((done) => {
            server.close(() => done());
          });
        },
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    if (transport === 'tcp') {
      const tcp = parseTcpEndpoint(endpoint);
      server.listen(tcp.port, tcp.host);
    } else {
      server.listen(endpoint);
    }
  });
}
