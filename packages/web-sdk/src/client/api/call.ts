/**
 * Object-parameterized HTTP call helpers for the browser domain APIs.
 *
 * Every domain adapter and the composed `WireClient` accept one request object
 * (`{ method, path, query?, body?, decode?, asText?, signal? }`) instead of a
 * positional `(method, path, body, asText, opts)` tuple, so callers never pass
 * placeholder `undefined`s and query encoding/decoding stay declarative.
 */

import type { HttpTransport } from '../runtime/http-transport.ts';
import type { WireDecoder } from '../runtime/wire-decode.ts';
import { buildQueryString, type QueryParams } from '../runtime/wire-url.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiCallRequest<T = unknown> {
  readonly method: HttpMethod;
  readonly path: string;
  readonly query?: QueryParams | undefined;
  readonly body?: unknown;
  readonly asText?: boolean | undefined;
  readonly decode?: WireDecoder<T> | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type ApiCall = <T = unknown>(request: ApiCallRequest<T>) => Promise<T>;

export type ApiCallWithHeaders = <T = unknown>(
  request: ApiCallRequest<T>,
) => Promise<{ data: T; headers: Headers }>;

/** Append a serialized query string to a path, omitting empty queries. */
export function composeCallPath(path: string, queryParams?: QueryParams): string {
  if (queryParams === undefined) return path;
  const search = buildQueryString(queryParams);
  return search === '' ? path : `${path}${search}`;
}

function callOptions<T>(request: ApiCallRequest<T>): {
  decode?: WireDecoder<T>;
  signal?: AbortSignal;
} {
  return {
    ...(request.decode !== undefined ? { decode: request.decode } : {}),
    ...(request.signal !== undefined ? { signal: request.signal } : {}),
  };
}

/** Execute one typed or opaque transport call from an object request. */
export function apiCall<T = unknown>(transport: HttpTransport, request: ApiCallRequest<T>): Promise<T> {
  const path = composeCallPath(request.path, request.query);
  if (request.decode !== undefined) {
    return transport.call<T>(request.method, path, request.body, request.asText, {
      decode: request.decode,
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });
  }
  return transport.call(
    request.method,
    path,
    request.body,
    request.asText,
    callOptions(request),
  ) as Promise<T>;
}

/** Execute one transport call and return both decoded data and response headers. */
export async function apiCallWithHeaders<T = unknown>(
  transport: HttpTransport,
  request: ApiCallRequest<T>,
): Promise<{ data: T; headers: Headers }> {
  const path = composeCallPath(request.path, request.query);
  if (request.decode !== undefined) {
    return transport.callWithHeaders<T>(request.method, path, request.body, request.asText, {
      decode: request.decode,
      ...(request.signal !== undefined ? { signal: request.signal } : {}),
    });
  }
  const result = await transport.callWithHeaders(
    request.method,
    path,
    request.body,
    request.asText,
    callOptions(request),
  );
  return { data: result.data as T, headers: result.headers };
}

/**
 * Wire clients built by `createClient` implement the object-parameterized
 * `ApiCall` signature. Legacy hand-written clients/tests may still expose the
 * old single-arity positional function; invoke those functionally until all
 * callers migrate.
 */
export async function invokeWireCall(call: unknown, request: ApiCallRequest): Promise<unknown> {
  if (typeof call !== 'function') {
    throw new TypeError('Wire client call is not available');
  }
  const fn = call as (...args: unknown[]) => unknown;
  if (fn.length >= 2) {
    return await fn(
      request.method,
      composeCallPath(request.path, request.query),
      request.body,
      request.asText,
      callOptions(request),
    );
  }
  return await fn(request);
}

/** Build the object-parameterized `WireClient.call` port from a transport. */
export function createWireCall(transport: HttpTransport): ApiCall {
  return <T = unknown>(request: ApiCallRequest<T>): Promise<T> => apiCall(transport, request);
}

/** Build the header-returning companion port from a transport. */
export function createWireCallWithHeaders(transport: HttpTransport): ApiCallWithHeaders {
  return <T = unknown>(request: ApiCallRequest<T>) => apiCallWithHeaders(transport, request);
}
