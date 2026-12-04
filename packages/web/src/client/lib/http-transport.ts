import type { AuthTokenResponse, WireErrorBody } from '../../shared/api.ts';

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
export interface HttpTransport {
  readonly baseUrl: string;
  call<T>(method: string, path: string, body?: unknown, asText?: boolean): Promise<T>;
  callWithHeaders<T>(
    method: string,
    path: string,
    body?: unknown,
    asText?: boolean,
  ): Promise<{ data: T; headers: Headers }>;
  upload<T>(path: string, file: Blob, mediaType: string): Promise<T>;
  tokenizedUrl(pathOrUrl: string): string;
  openSseStream<T>(opts: OpenSseStreamOptions<T>): EventStream;
  setAccessToken(token: string | null, expiresAt?: number | null): void;
  refreshSession(opts?: { silent?: boolean }): Promise<boolean>;
  notifyLoggedOut(): void;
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

async function parseResponse<T>(res: Response, asText = false): Promise<{ data: T; headers: Headers }> {
  if (res.status === 204) return { data: undefined as T, headers: res.headers };

  const text = await res.text();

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

export function createHttpTransport(options: ClientOptions = {}): HttpTransport {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  // Call fetch as a bare function, NOT as `options.fetchImpl(...)`.
  const doFetch = options.fetchImpl ?? globalThis.fetch;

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
        const res = await doFetch(`${baseUrl}/api/auth/refresh`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        if (!res.ok) {
          accessToken = null;
          accessExpiresAt = null;
          if (!silent) options.onUnauthenticated?.();
          return false;
        }
        const parsed = (await res.json()) as AuthTokenResponse;
        setAccessToken(parsed.accessToken, parsed.expiresAt);
        refreshCounter += 1;
        return true;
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

  async function callWithHeaders<T>(
    method: string,
    path: string,
    body?: unknown,
    asText = false,
  ): Promise<{ data: T; headers: Headers }> {
    await ensureFreshBeforeRequest(path);

    const runOnce = async (): Promise<Response> => {
      const headers = authHeaders();
      const init: RequestInit = { method, headers, credentials: 'same-origin' };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
        headers['content-type'] = 'application/json';
      }
      return doFetch(`${baseUrl}${path}`, init);
    };

    let res = await runOnce();
    if (res.status === 401 && !isAuthPath(path)) {
      const refreshed = await refreshSession({ silent: false });
      if (refreshed) {
        res = await runOnce();
      }
    }

    return parseResponse<T>(res, asText);
  }

  async function call<T>(method: string, path: string, body?: unknown, asText = false): Promise<T> {
    return (await callWithHeaders<T>(method, path, body, asText)).data;
  }

  async function upload<T>(path: string, file: Blob, mediaType: string): Promise<T> {
    await ensureFreshBeforeRequest(path);

    const runOnce = (): Promise<Response> =>
      doFetch(`${baseUrl}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          ...authHeaders(),
          'content-type': mediaType,
        },
        body: file,
      });

    let res = await runOnce();
    if (res.status === 401 && !isAuthPath(path)) {
      const refreshed = await refreshSession({ silent: false });
      if (refreshed) {
        res = await runOnce();
      }
    }

    return (await parseResponse<T>(res)).data;
  }

  // Tokens are never placed in query parameters: browser <img>/download elements
  // authenticate via the short-lived HttpOnly `dirijen_at` cookie on `/api`.
  function tokenizedUrl(pathOrUrl: string): string {
    if (!pathOrUrl) return pathOrUrl;
    if (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')) {
      return pathOrUrl;
    }
    return `${baseUrl}${pathOrUrl}`;
  }

  function openSseStream<T>(opts: OpenSseStreamOptions<T>): EventStream {
    const controller = new AbortController();
    const state = { lastSeq: 0, closed: false, attempt: 0 };

    const run = async (): Promise<void> => {
      while (!state.closed) {
        const path = opts.buildUrl(state.lastSeq);
        const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${baseUrl}${path}`;
        try {
          await ensureFreshBeforeRequest(path);

          const openOnce = (): Promise<Response> =>
            doFetch(url, {
              credentials: 'same-origin',
              headers: {
                accept: 'text/event-stream',
                ...authHeaders(),
              },
              signal: controller.signal,
            });

          let res = await openOnce();
          if (res.status === 401) {
            const refreshed = await refreshSession({ silent: false });
            if (refreshed) {
              res = await openOnce();
            } else {
              state.closed = true;
              opts.onError?.(new WireError(401, 'UNAUTHORIZED', 'session expired'), state.attempt + 1);
              return;
            }
          }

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
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait);
          if (typeof timer === 'object' && 'unref' in timer) timer.unref();
        });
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
    setAccessToken,
    refreshSession,
    notifyLoggedOut,
  };
}
