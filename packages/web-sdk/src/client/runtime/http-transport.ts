import { sleep } from '@dirijen/platform/sleep';
import { decodeResponse } from './http-transport-decode.ts';
import {
  type AuthBroadcastChannelPort,
  type AuthBroadcastMessage,
  type ClientOptions,
  DEFAULT_AUTH_CHANNEL_NAME,
  DEFAULT_AUTH_LOCK_NAME,
  DEFAULT_AUTH_PATH_PREFIX,
  DEFAULT_AUTH_REFRESH_PATH,
  DEFAULT_PROACTIVE_REFRESH_SKEW_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  normalizeAuthPathPrefix,
  resolveBroadcastChannel,
  resolveLocksPort,
  resolveTransportUrl,
  sessionIdFromAccessToken,
  sseReconnectDelayMs,
} from './http-transport-options.ts';
import { nextSseCursor, parseSseFrameData, splitSseFrames } from './sse-parse.ts';
import { authRefreshDecoder } from './wire-core-schemas.ts';
import { decodeUnknown, type WireDecoder } from './wire-decode.ts';
import { WireError } from './wire-error.ts';
import { buildQueryString, type QueryParams } from './wire-url.ts';

export * from './http-transport-options.ts';
export { WireError } from './wire-error.ts';

import { type BoundedFetchHandle, readBoundedBody, timeoutError, withDeadline } from './http-deadline.ts';

export type { BoundedFetchHandle, DeadlineHandle } from './http-deadline.ts';
export { withDeadline } from './http-deadline.ts';

export interface EventStream {
  /** Stop following. Safe to call more than once. */
  close(): void;
  /** The highest `seq` or `id` observed — the resume point, exposed for tests/diagnostics. */
  readonly lastSeq: number;
  readonly closed: boolean;
}

export interface OpenSseStreamOptions<T> {
  buildUrl: (cursor: number) => string;
  cursorOf: (item: T) => number;
  /** Validates each parsed SSE data frame before it reaches `cursorOf`/`onItem`. */
  decode: WireDecoder<T>;
  onItem?: ((item: T) => void) | undefined;
  onError?: ((error: unknown, attempt: number) => void) | undefined;
  onOpen?: (() => void) | undefined;
}

/**
 * Low-level HTTP + SSE transport port used by every browser domain API adapter.
 *
 * Isolates URL normalization, in-memory access-token injection, single-flight
 * refresh-token rotation + 401 retry, error shaping, and SSE reconnection so
 * individual resource clients stay declarative and testable.
 */
/** Per-call options for JSON/upload calls. */
export interface CallOptions<T = unknown> {
  /**
   * Caller abort signal. Combines with the per-request deadline for BOTH the
   * headers wait and the body read; a parent abort surfaces as the signal's
   * abort reason (not a `TIMEOUT` WireError).
   */
  readonly signal?: AbortSignal;
  /** Required on typed calls; validates the decoded wire value before it is returned. */
  readonly decode?: WireDecoder<T>;
}

export interface DecodeCallOptions<T> extends CallOptions<T> {
  readonly decode: WireDecoder<T>;
}

export interface HttpTransport {
  readonly baseUrl: string;
  /** Typed call; a decoder is mandatory so the return type is backed at runtime. */
  call<T>(
    method: string,
    path: string,
    body: unknown,
    asText: boolean | undefined,
    opts: DecodeCallOptions<T>,
  ): Promise<T>;
  /** Untyped call for deliberately opaque endpoints (returns raw decoded JSON as `unknown`). */
  call(method: string, path: string, body?: unknown, asText?: boolean, opts?: CallOptions): Promise<unknown>;
  callWithHeaders<T>(
    method: string,
    path: string,
    body: unknown,
    asText: boolean | undefined,
    opts: DecodeCallOptions<T>,
  ): Promise<{ data: T; headers: Headers }>;
  callWithHeaders(
    method: string,
    path: string,
    body?: unknown,
    asText?: boolean,
    opts?: CallOptions,
  ): Promise<{ data: unknown; headers: Headers }>;
  upload<T>(path: string, file: Blob, mediaType: string, opts: DecodeCallOptions<T>): Promise<T>;
  upload(path: string, file: Blob, mediaType: string, opts?: CallOptions): Promise<unknown>;
  tokenizedUrl(pathOrUrl: string): string;
  openSseStream<T>(opts: OpenSseStreamOptions<T>): EventStream;
  /** Open an authenticated response stream (for binary plugin transports). */
  openBinaryStream(
    path: string,
    opts?: {
      readonly signal?: AbortSignal | undefined;
      readonly headers?: Readonly<Record<string, string>> | undefined;
    },
  ): Promise<Response>;
  setAccessToken(token: string | null, expiresAt?: number | null): void;
  /**
   * Server-issued session id (`sid` claim, the refresh-token family) of the
   * current in-memory access token, or `null` when there is no token or it
   * is not a JWT carrying a string `sid`. The claim is UNVERIFIED — the
   * server still verifies every request — so this is only safe for
   * client-side scoping (e.g. per-session cache namespaces), never trust.
   */
  sessionId(): string | null;
  refreshSession(opts?: { silent?: boolean }): Promise<boolean>;
  notifyLoggedOut(): void;
}

export const enc = encodeURIComponent;

export function query(params: QueryParams): string {
  return buildQueryString(params);
}

export function createHttpTransport(options: ClientOptions = {}): HttpTransport {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  // Call fetch as a bare function, NOT as `options.fetchImpl(...)`.
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const now = options.clock?.now ?? options.now ?? Date.now;
  const auth = options.auth ?? {};
  const authPathPrefix = normalizeAuthPathPrefix(auth.pathPrefix ?? DEFAULT_AUTH_PATH_PREFIX);
  const authRefreshPath = auth.refreshPath ?? DEFAULT_AUTH_REFRESH_PATH;
  const authChannelName = auth.channelName === undefined ? DEFAULT_AUTH_CHANNEL_NAME : auth.channelName;
  const authLockName = auth.lockName ?? DEFAULT_AUTH_LOCK_NAME;
  const proactiveRefreshSkewMs = auth.proactiveRefreshSkewMs ?? DEFAULT_PROACTIVE_REFRESH_SKEW_MS;
  const retryPolicy = options.retry ?? {};
  const realm = options.realm;
  const sleepImpl = realm?.sleep ?? sleep;

  /**
   * One bounded fetch attempt: the deadline stays live in the returned
   * handle until the caller signals `done()` after consuming the body, so
   * it covers headers AND body reads. Deadline expiry (either phase) shapes
   * as `WireError(0, 'TIMEOUT')` so UI code can offer retry instead of
   * spinning; a parent abort propagates as its own abort reason. The SSE
   * stream is deliberately not routed through here — it owns its controller
   * and reconnect loop.
   */
  const fetchBounded = async (
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<BoundedFetchHandle> => {
    const deadline = withDeadline(timeoutMs, init.signal ?? undefined);
    let response: Response;
    try {
      response = await doFetch(url, { ...init, signal: deadline.signal });
    } catch (error) {
      const timedOut = deadline.timedOut();
      deadline.cleanup();
      if (timedOut) throw timeoutError(timeoutMs);
      throw error;
    }
    return {
      response,
      deadline,
      timeoutMs,
      done: () => deadline.cleanup(),
    };
  };

  /**
   * Fetch and fully read the body inside the deadline's lifetime, then
   * release it. Reading before any refresh/retry decision also frees the
   * connection and keeps the (small) error body for decoding.
   */
  const fetchBoundedText = async (
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<{ response: Response; text: string }> => {
    const handle = await fetchBounded(url, init, timeoutMs);
    try {
      const text =
        handle.response.status === 204
          ? ''
          : await readBoundedBody(handle, async () => handle.response.text());
      return { response: handle.response, text };
    } finally {
      handle.done();
    }
  };

  let accessToken: string | null = options.token ?? null;
  let accessExpiresAt: number | null = null;
  let refreshPromise: Promise<boolean> | null = null;
  let refreshCounter = 0;

  const readAccessToken = (): string | null =>
    auth.getAccessToken !== undefined ? auth.getAccessToken() : accessToken;
  const recordToken = (token: string | null, expiresAt: number | null): void => {
    accessToken = token;
    accessExpiresAt = expiresAt;
    auth.onTokenChanged?.(token, expiresAt);
  };

  const channel: AuthBroadcastChannelPort | null = resolveBroadcastChannel(realm, authChannelName);
  if (channel !== null) {
    channel.addEventListener('message', (event) => {
      const msg = event.data as AuthBroadcastMessage | null | undefined;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'refreshed' && typeof msg.accessToken === 'string') {
        recordToken(msg.accessToken, typeof msg.expiresAt === 'number' ? msg.expiresAt : null);
        refreshCounter += 1;
      } else if (msg.type === 'logged-out') {
        recordToken(null, null);
        options.onUnauthenticated?.();
      }
    });
  }

  const isAuthPath = (path: string): boolean => {
    const withoutBase = baseUrl !== '' && path.startsWith(baseUrl) ? path.slice(baseUrl.length) : path;
    return withoutBase.startsWith(authPathPrefix);
  };

  const setAccessToken = (token: string | null, expiresAt: number | null = null): void => {
    recordToken(token, expiresAt);
    if (token !== null && expiresAt !== null && channel !== null) {
      channel.postMessage({
        type: 'refreshed',
        accessToken: token,
        expiresAt,
      } satisfies AuthBroadcastMessage);
    }
  };

  const notifyLoggedOut = (): void => {
    recordToken(null, null);
    if (channel !== null) {
      channel.postMessage({ type: 'logged-out' } satisfies AuthBroadcastMessage);
    }
  };

  const authHeaders = (): Record<string, string> => {
    const token = readAccessToken();
    return token === null ? {} : { authorization: `Bearer ${token}` };
  };

  const refreshUrl = resolveTransportUrl(baseUrl, authRefreshPath);

  const executeRefresh = async (silent: boolean): Promise<boolean> => {
    const startCounter = refreshCounter;

    const failRefresh = (): false => {
      recordToken(null, null);
      if (!silent) options.onUnauthenticated?.();
      return false;
    };

    const perform = async (): Promise<boolean> => {
      // Another tab may have already completed rotation while we waited on the lock.
      if (refreshCounter !== startCounter && readAccessToken() !== null) {
        return true;
      }
      if (auth.refresh !== undefined) {
        const deadline = withDeadline(requestTimeoutMs);
        try {
          const result = await auth.refresh({
            url: refreshUrl,
            silent,
            requestTimeoutMs,
            signal: deadline.signal,
          });
          if (result === null) return failRefresh();
          setAccessToken(result.accessToken, result.expiresAt);
          refreshCounter += 1;
          return true;
        } catch {
          return false;
        } finally {
          deadline.cleanup();
        }
      }
      try {
        const handle = await fetchBounded(
          refreshUrl,
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          },
          requestTimeoutMs,
        );
        try {
          if (!handle.response.ok) return failRefresh();
          const raw: unknown = await readBoundedBody(handle, async () => handle.response.json());
          let parsed: ReturnType<typeof authRefreshDecoder>;
          try {
            parsed = authRefreshDecoder(raw);
          } catch {
            return failRefresh();
          }
          setAccessToken(parsed.accessToken, parsed.expiresAt);
          refreshCounter += 1;
          return true;
        } finally {
          handle.done();
        }
      } catch {
        return false;
      }
    };

    const locks = resolveLocksPort(realm);
    if (locks !== null) {
      return locks.request(authLockName, perform);
    }
    return perform();
  };

  const refreshSession = (opts: { silent?: boolean } = {}): Promise<boolean> => {
    if (refreshPromise !== null) return refreshPromise;
    const silent = opts.silent === true;
    refreshPromise = executeRefresh(silent).finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  };

  const ensureFreshBeforeRequest = async (path: string): Promise<void> => {
    if (isAuthPath(path) || accessExpiresAt === null) return;
    if (now() >= accessExpiresAt - proactiveRefreshSkewMs) {
      await refreshSession({ silent: false });
    }
  };

  const resolveUrl = (pathOrUrl: string): string => resolveTransportUrl(baseUrl, pathOrUrl);

  const withAuthorizedRetry = async <T>(args: {
    readonly path: string;
    readonly attempt: () => Promise<T>;
    readonly statusOf: (value: T) => number;
    readonly onRefreshFailed?: () => void;
  }): Promise<T> => {
    if (!isAuthPath(args.path)) await ensureFreshBeforeRequest(args.path);
    let value = await args.attempt();
    if (args.statusOf(value) === 401 && !isAuthPath(args.path)) {
      const refreshed = await refreshSession({ silent: false });
      if (refreshed) value = await args.attempt();
      else args.onRefreshFailed?.();
    }
    return value;
  };

  const fetchAuthorizedResponse = async (
    path: string,
    init: () => RequestInit,
    onRefreshFailed?: () => void,
  ): Promise<Response> =>
    withAuthorizedRetry({
      path,
      attempt: () => doFetch(resolveUrl(path), init()),
      statusOf: (response) => response.status,
      ...(onRefreshFailed !== undefined ? { onRefreshFailed } : {}),
    });

  async function callWithHeaders<T>(
    method: string,
    path: string,
    body: unknown,
    asText: boolean | undefined,
    opts: DecodeCallOptions<T>,
  ): Promise<{ data: T; headers: Headers }>;
  async function callWithHeaders(
    method: string,
    path: string,
    body?: unknown,
    asText?: boolean,
    opts?: CallOptions,
  ): Promise<{ data: unknown; headers: Headers }>;
  async function callWithHeaders<T>(
    method: string,
    path: string,
    body?: unknown,
    asText = false,
    opts?: CallOptions<T>,
  ): Promise<{ data: T; headers: Headers }> {
    const decoder = opts?.decode ?? (decodeUnknown as WireDecoder<T>);
    const attempt = await withAuthorizedRetry({
      path,
      attempt: () => {
        const headers = authHeaders();
        const init: RequestInit = { method, headers, credentials: 'same-origin' };
        if (opts?.signal !== undefined) init.signal = opts.signal;
        if (body !== undefined) {
          init.body = JSON.stringify(body);
          headers['content-type'] = 'application/json';
        }
        return fetchBoundedText(resolveUrl(path), init, requestTimeoutMs);
      },
      statusOf: (result) => result.response.status,
    });
    return decodeResponse(attempt.response, attempt.text, asText, decoder);
  }

  async function call<T>(
    method: string,
    path: string,
    body: unknown,
    asText: boolean | undefined,
    opts: DecodeCallOptions<T>,
  ): Promise<T>;
  async function call(
    method: string,
    path: string,
    body?: unknown,
    asText?: boolean,
    opts?: CallOptions,
  ): Promise<unknown>;
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    asText = false,
    opts?: CallOptions<T>,
  ): Promise<T> {
    const decoder = opts?.decode ?? (decodeUnknown as WireDecoder<T>);
    return (await callWithHeaders<T>(method, path, body, asText, { ...opts, decode: decoder })).data;
  }

  async function upload<T>(
    path: string,
    file: Blob,
    mediaType: string,
    opts: DecodeCallOptions<T>,
  ): Promise<T>;
  async function upload(path: string, file: Blob, mediaType: string, opts?: CallOptions): Promise<unknown>;
  async function upload<T>(path: string, file: Blob, mediaType: string, opts?: CallOptions<T>): Promise<T> {
    const decoder = opts?.decode ?? (decodeUnknown as WireDecoder<T>);
    const attempt = await withAuthorizedRetry({
      path,
      attempt: () => {
        const init: RequestInit = {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            ...authHeaders(),
            'content-type': mediaType,
          },
          body: file,
        };
        if (opts?.signal !== undefined) init.signal = opts.signal;
        return fetchBoundedText(resolveUrl(path), init, uploadTimeoutMs);
      },
      statusOf: (result) => result.response.status,
    });
    return decodeResponse(attempt.response, attempt.text, false, decoder).data;
  }

  // Tokens are never placed in query parameters: browser <img>/download elements
  // authenticate via the short-lived HttpOnly `dirijen_at` cookie on `/api`.
  function tokenizedUrl(pathOrUrl: string): string {
    return resolveUrl(pathOrUrl);
  }

  async function openBinaryStream(
    path: string,
    opts: {
      readonly signal?: AbortSignal | undefined;
      readonly headers?: Readonly<Record<string, string>> | undefined;
    } = {},
  ): Promise<Response> {
    // Streaming responses keep the caller-owned abort signal for their whole
    // lifetime; only auth retry, URL resolution, and error decoding are shared.
    const response = await fetchAuthorizedResponse(path, () => ({
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        accept: 'application/octet-stream',
        ...opts.headers,
        ...authHeaders(),
      },
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    }));
    if (!response.ok) {
      const text = await response.text();
      decodeResponse(response, text, false, decodeUnknown);
    }
    return response;
  }

  function openSseStream<T>(opts: OpenSseStreamOptions<T>): EventStream {
    const controller = new AbortController();
    const state = { lastSeq: 0, closed: false, attempt: 0 };

    const run = async (): Promise<void> => {
      while (!state.closed) {
        const path = opts.buildUrl(state.lastSeq);
        try {
          const res = await fetchAuthorizedResponse(
            path,
            () => ({
              credentials: 'same-origin',
              headers: {
                accept: 'text/event-stream',
                ...authHeaders(),
              },
              signal: controller.signal,
            }),
            () => {
              state.closed = true;
              opts.onError?.(new WireError(401, 'UNAUTHORIZED', 'session expired'), state.attempt + 1);
            },
          );
          if (state.closed) return;

          if (!res.ok || res.body === null) {
            throw new WireError(res.status, 'STREAM', `event stream refused: ${res.status}`);
          }

          state.attempt = 0;
          opts.onOpen?.();

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const split = splitSseFrames(buffer);
            buffer = split.remainder;
            for (const frame of split.frames) {
              const data = parseSseFrameData(frame);

              if (data !== '') {
                try {
                  const raw: unknown = JSON.parse(data);
                  const parsed = opts.decode(raw);
                  const cursor = nextSseCursor(state.lastSeq, opts.cursorOf(parsed));
                  state.lastSeq = cursor;
                  opts.onItem?.(parsed);
                } catch {
                  // Ignore malformed frame from server.
                }
              }
            }
          }
        } catch (error) {
          if (state.closed || controller.signal.aborted) return;
          state.attempt += 1;
          opts.onError?.(error, state.attempt);
        }

        if (state.closed) return;

        const wait = sseReconnectDelayMs(state.attempt, retryPolicy);
        await sleepImpl(wait, controller.signal).catch(() => undefined);
      }
    };

    void run();

    return {
      close() {
        state.closed = true;
        controller.abort();
      },
      get lastSeq() {
        return state.lastSeq;
      },
      get closed() {
        return state.closed;
      },
    };
  }

  return {
    baseUrl,
    call,
    callWithHeaders,
    upload,
    tokenizedUrl,
    openSseStream,
    openBinaryStream,
    setAccessToken,
    sessionId: () => sessionIdFromAccessToken(readAccessToken()),
    refreshSession,
    notifyLoggedOut,
  };
}
