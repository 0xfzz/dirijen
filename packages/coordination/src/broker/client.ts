/**
 * Broker client and scoped Effect RPC call.
 */
import { connect, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { Cause, Duration, Effect, Exit, Option } from 'effect';
import {
  type BrokerClientFailure,
  BrokerConnectError,
  BrokerProtocolError,
  BrokerRpcError,
  BrokerTimeoutError,
  brokerFailureToCoordError,
} from '../errors.ts';
import { CoordError, type CoordErrorCode, type CoordEvent, type CoordMessage } from '../types.ts';
import { type CoordRequestFrame, type CoordResponseFrame, parseTcpEndpoint } from './types.ts';

export interface CoordClientOptions {
  readonly endpoint: string;
  readonly transport?: 'unix' | 'pipe' | 'tcp';
  readonly token: string;
  readonly timeoutMs?: number;
}

export interface CoordClient {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

let requestCounter = 0;

type ParsedResponse =
  | { readonly kind: 'skip' }
  | { readonly kind: 'done'; readonly frame: CoordResponseFrame }
  | { readonly kind: 'invalid'; readonly reason: string };

/** Interpret one NDJSON response line for request `id`. */
function parseResponseLine(line: string, id: string): ParsedResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { kind: 'invalid', reason: 'broker returned invalid JSON response' };
  }
  const record =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const errFrame = (): CoordResponseFrame => ({
    id,
    kind: 'err',
    code: typeof record['code'] === 'string' ? (record['code'] as CoordErrorCode) : 'INVALID_STATE',
    message: typeof record['message'] === 'string' ? record['message'] : '',
  });
  if (record['id'] === '' && record['kind'] === 'err') return { kind: 'done', frame: errFrame() };
  if (record['id'] !== id) return { kind: 'skip' };
  const kind = record['kind'];
  if (kind === 'ok') return { kind: 'done', frame: { id, kind: 'ok', result: record['result'] } };
  if (kind === 'err') return { kind: 'done', frame: errFrame() };
  if (kind === 'event') {
    return { kind: 'done', frame: { id, kind: 'event', data: record['data'] as CoordEvent | CoordMessage } };
  }
  return { kind: 'invalid', reason: 'broker returned an unknown response frame' };
}

/**
 * One broker RPC as a scoped Effect: the socket is an acquired resource whose
 * finalizer always destroys it, and one timeout bounds connect + response.
 */
export function coordCallEffect(
  opts: CoordClientOptions,
  method: string,
  params: Record<string, unknown> = {},
): Effect.Effect<CoordResponseFrame, BrokerClientFailure> {
  const transport = opts.transport ?? (opts.endpoint.startsWith('/') ? 'unix' : 'pipe');
  let connected = false;
  const acquireSocket = Effect.acquireRelease(
    Effect.callback<Socket, BrokerConnectError>((resume) => {
      const socket =
        transport === 'tcp'
          ? (() => {
              const tcp = parseTcpEndpoint(opts.endpoint);
              return connect({ host: tcp.host, port: tcp.port });
            })()
          : connect(opts.endpoint);
      let done = false;
      const removeConnectListeners = (): void => {
        socket.removeAllListeners('connect');
        socket.removeAllListeners('error');
      };
      socket.once('error', (cause) => {
        if (done) return;
        done = true;
        removeConnectListeners();
        socket.destroy();
        resume(Effect.fail(new BrokerConnectError({ socketPath: opts.endpoint, cause })));
      });
      socket.once('connect', () => {
        if (done) return;
        done = true;
        socket.removeAllListeners('error');
        socket.removeAllListeners('connect');
        connected = true;
        resume(Effect.succeed(socket));
      });
      return Effect.sync(() => {
        if (done) return;
        done = true;
        removeConnectListeners();
        socket.destroy();
      });
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  const program = Effect.gen(function* () {
    const socket = yield* acquireSocket;
    requestCounter += 1;
    const id = `req_${requestCounter}`;
    const frame: CoordRequestFrame = { id, auth: opts.token, method, params };
    return yield* Effect.callback<CoordResponseFrame, BrokerClientFailure>((resume) => {
      let buffer = '';
      const decoder = new StringDecoder('utf8');
      socket.on('data', (chunk: Buffer | string) => {
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        for (;;) {
          const newline = buffer.indexOf('\n');
          if (newline < 0) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line === '') continue;
          const parsed = parseResponseLine(line, id);
          if (parsed.kind === 'skip') continue;
          if (parsed.kind === 'invalid')
            resume(Effect.fail(new BrokerProtocolError({ reason: parsed.reason })));
          else resume(Effect.succeed(parsed.frame));
          return;
        }
      });
      socket.on('error', (error) => resume(Effect.fail(new BrokerRpcError({ error }))));
      socket.on('close', () =>
        resume(
          Effect.fail(new BrokerProtocolError({ reason: 'broker closed the connection before responding' })),
        ),
      );
      socket.write(`${JSON.stringify(frame)}\n`);
    });
  }).pipe(Effect.scoped);
  if (opts.timeoutMs === undefined) return program;
  const timeoutMs = opts.timeoutMs;
  return program.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => Effect.fail(new BrokerTimeoutError({ method: connected ? method : '', timeoutMs })),
    }),
  );
}

export function createCoordClient(opts: CoordClientOptions): CoordClient {
  return {
    async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      const exit = await Effect.runPromiseExit(coordCallEffect(opts, method, params));
      if (Exit.isFailure(exit)) {
        const expected = Cause.findErrorOption(exit.cause);
        if (Option.isSome(expected)) throw brokerFailureToCoordError(expected.value);
        throw Cause.squash(exit.cause);
      }
      const response = exit.value;
      if (response.kind === 'err') throw new CoordError(response.code, response.message);
      if (response.kind === 'ok') return response.result as T;
      throw new CoordError('INVALID_STATE', 'unexpected event frame before response');
    },
  };
}
