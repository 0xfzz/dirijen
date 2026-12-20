import { sleep } from '@dirijen/platform/sleep';
import type { AuthTokenResponse, WireErrorBody } from '../../contracts/index.ts';

/** A wire failure, carrying the status and core's own code so the UI can branch. */
export class WireError extends Error {
  readonly status: number;
  readonly code: string;
  readonly hint: string | undefined;

  constructor(status: number, code: string, message: string, hint?: string) {
    super(message);
    this.name = 'WireError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }

  /** A 401 means authentication is required or the session expired. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

export interface ClientOptions {
  /** Defaults to same-origin, which is the only supported topology (§8). */
  baseUrl?: string;
  /** Optional initial access token held in memory (never written to web storage). */
  token?: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  /** Invoked when a session expires or is logged out (across tabs too). */
  onUnauthenticated?: () => void;
  /** Per-request deadline (ms) for JSON calls; every call is bounded so a stalled network can never spin forever. Default 30s. */
  requestTimeoutMs?: number;
  /** Per-request deadline (ms) for uploads. Default 120s. */
  uploadTimeoutMs?: number;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;

export interface DeadlineHandle {
  readonly signal: AbortSignal;
  /** True when the deadline (not a parent abort) fired. */
  timedOut(): boolean;
  /** Release the timer + parent listener. Always call exactly once. */
  cleanup(): void;
}

/**
 * Combine a caller signal with a hard deadline. The returned signal aborts
 * when either fires; `timedOut()` distinguishes the deadline so callers can
 * surface a timeout error instead of a generic abort.
 */
export function withDeadline(timeoutMs: number, parent?: AbortSignal): DeadlineHandle {
  const timeout = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const signals = [parent, timeout].filter((signal): signal is AbortSignal => signal !== undefined);
  const signal =
    signals.length === 0
      ? new AbortController().signal
      : signals.length === 1
        ? (signals[0] as AbortSignal)
        : AbortSignal.any(signals);
  return {
    signal,
    timedOut: () => timeout?.aborted === true,
    cleanup: () => {
      // `AbortSignal.timeout` timers are unref'd and `AbortSignal.any` has no
      // listeners to release; kept for the DeadLineHandle API.
    },
  };
}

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
export interface CallOptions {
  /**
   * Caller abort signal. Combines with the per-request deadline for BOTH the
   * headers wait and the body read; a parent abort surfaces as the signal's
   * abort reason (not a `TIMEOUT` WireError).
   */
  readonly signal?: AbortSignal;
}

export interface HttpTransport {
  readonly baseUrl: string;
  call<T>(method: string, path: string, body?: unknown, asText?: boolean, opts?: CallOptions): Promise<T>;
  callWithHeaders<T>(
    method: string,
    path: string,
    body?: unknown,
    asText?: boolean,
    opts?: CallOptions,
  ): Promise<{ data: T; headers: Headers }>;
  upload<T>(path: string, file: Blob, mediaType: string, opts?: CallOptions): Promise<T>;
  tokenizedUrl(pathOrUrl: string): string;
  openSseStream<T>(opts: OpenSseStreamOptions<T>): EventStream;
  /** Open an authenticated response stream (for binary plugin transports). */
  openBinaryStream(path: string, opts?: { readonly signal?: AbortSignal | undefined }): Promise<Response>;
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

/** Extract the `sid` claim from a JWT access token without verifying it. */
function sessionIdFromAccessToken(token: string | null): string | null {
  if (token === null) return null;
  const parts = token.split('.');
  const payloadPart = parts[1];
  if (parts.length !== 3 || payloadPart === undefined || payloadPart === '') return null;
  try {
    const base64 = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
    const padded = `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`;
    const parsed: unknown = JSON.parse(globalThis.atob(padded));
    if (parsed === null || typeof parsed !== 'object') return null;
    const sid = (parsed as Record<string, unknown>)['sid'];
    return typeof sid === 'string' && sid.trim() !== '' ? sid : null;
  } catch {
    return null;
  }
}

export const enc = encodeURIComponent;

export function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

const MAX_BACKOFF_MS = 10_000;
const PROACTIVE_REFRESH_SKEW_MS = 30_000;
const AUTH_CHANNEL_NAME = 'dirijen-web:auth';
const AUTH_LOCK_NAME = 'dirijen-web:auth-refresh';

type AuthBroadcastMessage =
  | { type: 'refreshed'; accessToken: string; expiresAt: number }
  | { type: 'logged-out' };

/** Decode an already-read body: wire error shape on failure, else JSON/text. */
function decodeResponse<T>(res: Response, text: string, asText = false): { data: T; headers: Headers } {
  if (res.status === 204) return { data: undefined as T, headers: res.headers };

  // A failure is the wire's error shape in every case, so decode it before
  // deciding how to return a success.
  if (!res.ok) {
    let failure: unknown = null;
    if (text !== '') {
      try {
        failure = JSON.parse(text);
      } catch {
        failure = text;
      }
    }
    const shaped = failure as WireErrorBody | string | null;
    if (shaped !== null && typeof shaped === 'object' && 'error' in shaped) {
      const { code, message, hint } = shaped.error;
      throw new WireError(res.status, code, message, hint);
    }
    throw new WireError(res.status, 'INTERNAL', typeof shaped === 'string' ? shaped : res.statusText);
  }

  if (asText) return { data: text as T, headers: res.headers };

  if (text === '') return { data: null as T, headers: res.headers };
  try {
    return { data: JSON.parse(text) as T, headers: res.headers };
  } catch {
    return { data: text as T, headers: res.headers };
  }
}

/**
 * A fetched response whose deadline is still live. The caller MUST read the
 * body through {@link readBoundedBody} (or otherwise finish consuming it)
 * and then call {@link BoundedFetchHandle.done} exactly once — the deadline
 * covers headers AND body, so cleaning up at headers would let a stalled
 * body hang forever.
 */
export interface BoundedFetchHandle {
  readonly response: Response;
  readonly deadline: DeadlineHandle;
  readonly timeoutMs: number;
  /** Release the deadline timer + parent listener. Idempotent. */
  done(): void;
}

function timeoutError(timeoutMs: number): WireError {
  return new WireError(0, 'TIMEOUT', `request timed out after ${timeoutMs} ms`);
}

/**
 * Run a body read (`res.text()`, `res.json()`, …) under a live deadline
 * handle. The read races the deadline signal: expiry surfaces as
 * `WireError(0, 'TIMEOUT')` even if the underlying body ignores abort,
 * while a parent abort surfaces as the parent signal's own abort reason.
 */
async function readBoundedBody<T>(handle: BoundedFetchHandle, read: () => Promise<T>): Promise<T> {
  const { signal } = handle.deadline;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = (): void => {
      if (handle.deadline.timedOut()) reject(timeoutError(handle.timeoutMs));
      else reject(signal.reason ?? new DOMException('aborted', 'AbortError'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([(async () => read())(), aborted]);
  } catch (error) {
    // A real fetch body rejects with AbortError when the deadline aborts its
    // signal; normalize any deadline expiry (headers or body) to TIMEOUT.
    if (handle.deadline.timedOut()) throw timeoutError(handle.timeoutMs);
    throw error;
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  }
}

export function createHttpTransport(options: ClientOptions = {}): HttpTransport {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  // Call fetch as a bare function, NOT as `options.fetchImpl(...)`.
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;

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

  const channel: BroadcastChannel | null =
    typeof window !== 'undefined' && typeof globalThis.BroadcastChannel === 'function'
      ? new BroadcastChannel(AUTH_CHANNEL_NAME)
      : null;

  if (channel !== null) {
    channel.addEventListener('message', (event: MessageEvent<AuthBroadcastMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'refreshed' && typeof msg.accessToken === 'string') {
        accessToken = msg.accessToken;
        accessExpiresAt = typeof msg.expiresAt === 'number' ? msg.expiresAt : null;
        refreshCounter += 1;
      } else if (msg.type === 'logged-out') {
        accessToken = null;
        accessExpiresAt = null;
        options.onUnauthenticated?.();
      }
    });
  }

  const isAuthPath = (path: string): boolean => path.startsWith('/api/auth/');

  const setAccessToken = (token: string | null, expiresAt: number | null = null): void => {
    accessToken = token;
    accessExpiresAt = expiresAt;
    if (token !== null && expiresAt !== null && channel !== null) {
      channel.postMessage({
        type: 'refreshed',
        accessToken: token,
        expiresAt,
      } satisfies AuthBroadcastMessage);
    }
  };

  const notifyLoggedOut = (): void => {
    accessToken = null;
    accessExpiresAt = null;
    if (channel !== null) {
      channel.postMessage({ type: 'logged-out' } satisfies AuthBroadcastMessage);
    }
  };

  const authHeaders = (): Record<string, string> =>
    accessToken === null ? {} : { authorization: `Bearer ${accessToken}` };

  const executeRefresh = async (silent: boolean): Promise<boolean> => {
    const startCounter = refreshCounter;

    const perform = async (): Promise<boolean> => {
      // Another tab may have already completed rotation while we waited on the lock.
      if (refreshCounter !== startCounter && accessToken !== null) {
        return true;
      }
      try {
        const handle = await fetchBounded(
          `${baseUrl}/api/auth/refresh`,
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          },
          requestTimeoutMs,
        );
        try {
          if (!handle.response.ok) {
            accessToken = null;
            accessExpiresAt = null;
            if (!silent) options.onUnauthenticated?.();
            return false;
          }
          const parsed = (await readBoundedBody(handle, async () =>
            handle.response.json(),
          )) as AuthTokenResponse;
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

    const locks = typeof globalThis.navigator !== 'undefined' ? globalThis.navigator.locks : undefined;
    if (locks && typeof locks.request === 'function') {
      return locks.request(AUTH_LOCK_NAME, perform);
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
    if (Date.now() >= accessExpiresAt - PROACTIVE_REFRESH_SKEW_MS) {
      await refreshSession({ silent: false });
    }
  };

  const resolveUrl = (pathOrUrl: string): string => {
    if (!pathOrUrl) return pathOrUrl;
    if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) return pathOrUrl;
    return `${baseUrl}${pathOrUrl}`;
  };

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
    body?: unknown,
    asText = false,
    opts?: CallOptions,
  ): Promise<{ data: T; headers: Headers }> {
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
    return decodeResponse<T>(attempt.response, attempt.text, asText);
  }

  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    asText = false,
    opts?: CallOptions,
  ): Promise<T> {
    return (await callWithHeaders<T>(method, path, body, asText, opts)).data;
  }

  async function upload<T>(path: string, file: Blob, mediaType: string, opts?: CallOptions): Promise<T> {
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
    return decodeResponse<T>(attempt.response, attempt.text).data;
  }

  // Tokens are never placed in query parameters: browser <img>/download elements
  // authenticate via the short-lived HttpOnly `dirijen_at` cookie on `/api`.
  function tokenizedUrl(pathOrUrl: string): string {
    return resolveUrl(pathOrUrl);
  }

  async function openBinaryStream(
    path: string,
    opts: { readonly signal?: AbortSignal | undefined } = {},
  ): Promise<Response> {
    // Streaming responses keep the caller-owned abort signal for their whole
    // lifetime; only auth retry, URL resolution, and error decoding are shared.
    const response = await fetchAuthorizedResponse(path, () => ({
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/octet-stream', ...authHeaders() },
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    }));
    if (!response.ok) {
      const text = await response.text();
      decodeResponse<never>(response, text);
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

            let cut = buffer.indexOf('\n\n');
            while (cut >= 0) {
              const frame = buffer.slice(0, cut);
              buffer = buffer.slice(cut + 2);

              const data = frame
                .split('\n')
                .filter((line) => line.startsWith('data: '))
                .map((line) => line.slice(6))
                .join('\n');

              if (data !== '') {
                try {
                  const parsed = JSON.parse(data) as T;
                  const cursor = opts.cursorOf(parsed);
                  if (cursor > state.lastSeq) state.lastSeq = cursor;
                  opts.onItem?.(parsed);
                } catch {
                  // Ignore malformed frame from server.
                }
              }
              cut = buffer.indexOf('\n\n');
            }
          }
        } catch (error) {
          if (state.closed || controller.signal.aborted) return;
          state.attempt += 1;
          opts.onError?.(error, state.attempt);
        }

        if (state.closed) return;

        const wait = Math.min(MAX_BACKOFF_MS, 250 * 2 ** Math.min(state.attempt, 6));
        await sleep(wait, controller.signal).catch(() => undefined);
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
    sessionId: () => sessionIdFromAccessToken(accessToken),
    refreshSession,
    notifyLoggedOut,
  };
}
