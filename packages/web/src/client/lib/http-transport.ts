import type { WireErrorBody } from '../../shared/api.ts';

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

  /** A 401 means a token is required (or wrong) — the one error worth singling out. */
  get isUnauthorized(): boolean {
    return this.status === 401;
  }
}

export interface ClientOptions {
  /** Defaults to same-origin, which is the only supported topology (§8). */
  baseUrl?: string;
  /** Required only for a non-loopback bind. Sent as `Authorization: Bearer`. */
  token?: string;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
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
 * Isolates URL normalization, auth bearer injection, error shaping, and SSE
 * reconnection so individual resource clients stay declarative and testable.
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

  // `asText` is for routes whose payload IS text (an export), where parsing it
  // would be a type lie: the JSON export is served as application/json but is
  // a document the caller wants verbatim, not a value to consume.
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
  // Call fetch as a bare function, NOT as `options.fetchImpl(...)`. A property call
  // sets `this` to the options object, and browsers reject that with
  // "Failed to execute 'fetch' on 'Window': Illegal invocation".
  const doFetch = options.fetchImpl ?? globalThis.fetch;

  const authHeaders = (): Record<string, string> =>
    options.token === undefined ? {} : { authorization: `Bearer ${options.token}` };

  async function callWithHeaders<T>(
    method: string,
    path: string,
    body?: unknown,
    asText = false,
  ): Promise<{ data: T; headers: Headers }> {
    const headers = authHeaders();
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }

    const res = await doFetch(`${baseUrl}${path}`, init);
    return parseResponse<T>(res, asText);
  }

  async function call<T>(method: string, path: string, body?: unknown, asText = false): Promise<T> {
    return (await callWithHeaders<T>(method, path, body, asText)).data;
  }

  async function upload<T>(path: string, file: Blob, mediaType: string): Promise<T> {
    const res = await doFetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        ...authHeaders(),
        'content-type': mediaType,
      },
      body: file,
    });
    return (await parseResponse<T>(res)).data;
  }

  function tokenizedUrl(pathOrUrl: string): string {
    if (!pathOrUrl) return pathOrUrl;
    const full =
      pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')
        ? pathOrUrl
        : `${baseUrl}${pathOrUrl}`;
    if (options.token === undefined) return full;
    const sep = full.includes('?') ? '&' : '?';
    return `${full}${sep}token=${enc(options.token)}`;
  }

  function openSseStream<T>(opts: OpenSseStreamOptions<T>): EventStream {
    const controller = new AbortController();
    const state = { lastSeq: 0, closed: false, attempt: 0 };

    const run = async (): Promise<void> => {
      while (!state.closed) {
        const path = opts.buildUrl(state.lastSeq);
        const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${baseUrl}${path}`;
        try {
          const headers: Record<string, string> = {
            accept: 'text/event-stream',
            ...authHeaders(),
          };

          const res = await doFetch(url, { headers, signal: controller.signal });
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
  };
}
