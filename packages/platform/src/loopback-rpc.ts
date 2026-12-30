/**
 * Authenticated loopback-only HTTP JSON-RPC server binding.
 *
 * Lives in `@dirijen/platform` so higher layers (`@dirijen/runtime`) stay free
 * of `node:http`, `node:crypto`, and `node:path` imports.
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { errorMessage } from '@dirijen/protocol';

export const joinStatePath = (stateDir: string, file: string): string => join(resolve(stateDir), file);
export const parentDirPath = (path: string): string => dirname(path);
export const resolveAbsPath = (path: string): string => resolve(path);
export const randomHexToken = (bytes = 32): string => randomBytes(bytes).toString('hex');
export const newRpcId = (): string => randomUUID();

export function constantTimeBearerMatch(authHeader: string | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  const presented = authHeader.slice('Bearer '.length).trim();
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface LoopbackRpcRequest {
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export interface StartLoopbackRpcOptions {
  readonly host?: string;
  readonly port?: number;
  readonly token: string;
  readonly maxBodyBytes?: number;
  readonly onRpc: (req: LoopbackRpcRequest) => Promise<unknown>;
}

export interface LoopbackRpcHandle {
  readonly endpoint: string;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        rejectBody(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        rejectBody(new Error('invalid JSON body'));
      }
    });
    req.on('error', rejectBody);
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function startLoopbackRpcServer(options: StartLoopbackRpcOptions): Promise<LoopbackRpcHandle> {
  const host = options.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error(`runtime daemon binds loopback only, refused host "${host}"`);
  }
  const maxBodyBytes = options.maxBodyBytes ?? 2 * 1024 * 1024;
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST' || req.url !== '/rpc') {
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } });
        return;
      }
      if (!constantTimeBearerMatch(req.headers.authorization, options.token)) {
        sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORISED', message: 'invalid bearer token' } });
        return;
      }
      let body: unknown;
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: { code: 'BAD_REQUEST', message: errorMessage(error) } });
        return;
      }
      if (!isPlainRecord(body) || typeof body['id'] !== 'string' || typeof body['method'] !== 'string') {
        sendJson(res, 400, {
          ok: false,
          error: { code: 'BAD_REQUEST', message: 'expected { id, method, params? }' },
        });
        return;
      }
      const params = isPlainRecord(body['params']) ? body['params'] : {};
      try {
        const result = await options.onRpc({ id: body['id'], method: body['method'], params });
        sendJson(res, 200, { id: body['id'], ok: true, result });
      } catch (error) {
        sendJson(res, 200, {
          id: body['id'],
          ok: false,
          error: { code: 'RPC_ERROR', message: errorMessage(error) },
        });
      }
    })();
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(options.port ?? 0, host, () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('runtime daemon failed to resolve bound loopback port');
  }
  const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return {
    endpoint: `http://${formattedHost}:${address.port}`,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}
