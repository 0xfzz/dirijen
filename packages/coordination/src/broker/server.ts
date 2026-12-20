/**
 * NDJSON-over-local-socket broker server.
 */

import { createServer, type Server, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { chmodSync, unlinkSync } from '@dirijen/platform/fs';
import type { CoordService } from '../service.ts';
import { dispatchCoordRequest } from './dispatch.ts';
import { MAX_FRAME_BYTES, parseTcpEndpoint } from './types.ts';

export interface CoordServerOptions {
  readonly service: CoordService;
  readonly endpoint: string;
  readonly transport?: 'unix' | 'pipe' | 'tcp';
  readonly now?: () => number;
  readonly onActivity?: () => void;
  readonly activeConnectionsChanged?: (count: number) => void;
}

export interface CoordServer {
  readonly endpoint: string;
  readonly transport: 'unix' | 'pipe' | 'tcp';
  readonly connectionCount: () => number;
  close(): Promise<void>;
}

export function createCoordServer(opts: CoordServerOptions): Promise<CoordServer> {
  const { service, endpoint } = opts;
  const transport = opts.transport ?? (endpoint.startsWith('/') ? 'unix' : 'pipe');
  const now = opts.now ?? (() => Date.now());
  const sockets = new Set<Socket>();

  if (transport === 'unix') {
    try {
      unlinkSync(endpoint);
    } catch {
      // No stale socket file (or it was not removable); listen will report real failures.
    }
  }

  const MAX_CONCURRENT_PER_SOCKET = 32;

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    opts.activeConnectionsChanged?.(sockets.size);
    const disconnectController = new AbortController();
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let inFlight = 0;
    const pendingLines: string[] = [];

    const writeLine = (payload: string): void => {
      if (!socket.destroyed) socket.write(payload);
    };

    const drainLines = (): void => {
      while (inFlight < MAX_CONCURRENT_PER_SOCKET && pendingLines.length > 0 && !socket.destroyed) {
        const nextLine = pendingLines.shift();
        if (nextLine === undefined) break;
        inFlight += 1;
        void handleLine(socket, nextLine, disconnectController.signal).finally(() => {
          inFlight -= 1;
          drainLines();
        });
      }
    };

    socket.on('data', (chunk: Buffer | string) => {
      opts.onActivity?.();
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) {
          if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) {
            writeLine(
              `${JSON.stringify({
                id: '',
                kind: 'err',
                code: 'CAP_EXCEEDED',
                message: `request frame exceeds ${MAX_FRAME_BYTES} bytes`,
              })}\n`,
            );
            socket.destroy();
          }
          break;
        }
        const rawLine = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(rawLine, 'utf8') > MAX_FRAME_BYTES) {
          writeLine(
            `${JSON.stringify({
              id: '',
              kind: 'err',
              code: 'CAP_EXCEEDED',
              message: `request frame exceeds ${MAX_FRAME_BYTES} bytes`,
            })}\n`,
          );
          socket.destroy();
          return;
        }
        const line = rawLine.trim();
        if (line === '') continue;
        pendingLines.push(line);
      }
      drainLines();
    });
    const onDisconnect = (): void => {
      decoder.end();
      disconnectController.abort();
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
    const response = await dispatchCoordRequest(service, { id, auth, method, params }, now, signal);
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
          chmodSync(endpoint, 0o600);
        } catch {
          // Best-effort permissions; failure to chmod is surfaced by the host check.
        }
      }
      resolve({
        endpoint,
        transport,
        connectionCount: () => sockets.size,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of [...sockets]) socket.destroy();
            sockets.clear();
            server.close(() => done());
          }),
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
