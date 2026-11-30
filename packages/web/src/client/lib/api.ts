/**
 * The typed browser client for interface C.
 *
 * The browser speaks **interface C**, never core (PLAN §5). Every method here is
 * a thin, typed wrapper over one wire route — it does no transformation, because
 * transformation would be a second place for the protocol to live.
 *
 * The types all come from `src/shared/api.ts`, which derives them from core's own
 * `Dirijen` contract. `@dirijen/core` appears nowhere in this file, and the whole
 * shared module is `import type` only, so the browser bundle contains **zero core
 * code** — the boundary is enforced at build time, not by discipline.
 *
 * ## Why `fetch`, not `EventSource`
 *
 * `EventSource` reconnects for us but cannot set a request header, which forces
 * the token into the URL, and it gives no control over where a reconnect resumes
 * from. This client streams the response with `fetch`, so it can:
 *
 *   - send `Authorization: Bearer` when a token is configured;
 *   - resume from exactly the last `seq` it saw (`?since=`), which is what makes
 *     a reconnect **gap-free and duplicate-free**;
 *   - back off on its own schedule instead of the browser's fixed 3 s.
 */
import type {
  AdapterGetResponse,
  AdapterModelsResponse,
  AdapterNativeResponse,
  AdaptersListResponse,
  ArchiveBody,
  AttentionAnswerBody,
  AttentionAnswerResponse,
  AttentionFilter,
  AttentionListResponse,
  CommandsResponse,
  CreateWorkspaceBody,
  ForkBody,
  HealthInfo,
  LogEntry,
  LoginResponse,
  LogLevel,
  LogSource,
  LogsResponse,
  MessagesResponse,
  NativeHistoryResponse,
  PolicyExplainResponse,
  PolicyIntent,
  PolicyLoadBody,
  PromptAccepted,
  PromptBody,
  RenameBody,
  ResumeLatestBody,
  RollbackBody,
  ServerInfo,
  SessionFilter,
  SessionResponse,
  SessionsListResponse,
  SetConfigBody,
  SetModeBody,
  SetModelBody,
  ShellBody,
  SteerBody,
  StreamItem,
  WireErrorBody,
  WorkspaceCreateResponse,
  WorkspacesListResponse,
} from '../../shared/api.ts';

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

type Json = Record<string, unknown>;

export interface WireClient {
  readonly baseUrl: string;
  health(): Promise<HealthInfo>;
  info(): Promise<ServerInfo>;

  adapters(): Promise<AdaptersListResponse>;
  adapter(id: string): Promise<AdapterGetResponse>;
  adapterModels(id: string, opts?: { refresh?: boolean }): Promise<AdapterModelsResponse>;
  adapterNative(id: string, opts?: { cwd?: string }): Promise<AdapterNativeResponse>;
  adapterLogin(id: string): Promise<LoginResponse>;

  workspaces(): Promise<WorkspacesListResponse>;
  workspace(id: string): Promise<WorkspaceCreateResponse>;
  createWorkspace(body: CreateWorkspaceBody): Promise<WorkspaceCreateResponse>;

  sessions(filter?: SessionFilter): Promise<SessionsListResponse>;
  session(id: string): Promise<SessionResponse>;
  createSession(body: Json): Promise<SessionResponse>;
  deleteSession(id: string): Promise<void>;
  resumeLatest(body?: ResumeLatestBody): Promise<SessionResponse>;

  closeSession(id: string): Promise<void>;
  setModel(id: string, body: SetModelBody): Promise<SessionResponse>;
  setMode(id: string, body: SetModeBody): Promise<SessionResponse>;
  setConfig(id: string, body: SetConfigBody): Promise<SessionResponse>;
  commands(id: string): Promise<CommandsResponse>;
  fork(id: string, body?: ForkBody): Promise<SessionResponse>;
  compact(id: string): Promise<void>;
  rollback(id: string, body: RollbackBody): Promise<void>;
  rename(id: string, body: RenameBody): Promise<SessionResponse>;
  archive(id: string, body?: ArchiveBody): Promise<SessionResponse>;
  shell(id: string, body: ShellBody): Promise<void>;
  stopTask(id: string, taskId: string): Promise<void>;
  seen(id: string): Promise<SessionResponse>;
  interrupt(id: string): Promise<void>;
  steer(id: string, body: SteerBody): Promise<void>;
  resume(id: string): Promise<SessionResponse>;
  prompt(id: string, body: PromptBody): Promise<PromptAccepted>;
  messages(
    id: string,
    opts?: { limit?: number; afterSeq?: number; roles?: string[] },
  ): Promise<MessagesResponse>;
  messagesSnapshot(
    id: string,
    opts?: { limit?: number; afterSeq?: number; roles?: string[] },
  ): Promise<{ messages: MessagesResponse; seq: number }>;
  nativeHistory(id: string, opts?: { cursor?: string; limit?: number }): Promise<NativeHistoryResponse>;
  resumeNative(body: {
    adapterId: string;
    nativeId: string;
    cwd: string;
    title?: string;
  }): Promise<SessionResponse>;
  exportSession(id: string, format?: 'json' | 'markdown'): Promise<string>;

  attention(filter?: AttentionFilter): Promise<AttentionListResponse>;
  answerAttention(requestId: string, body: AttentionAnswerBody): Promise<AttentionAnswerResponse>;

  policyExplain(intent: PolicyIntent): Promise<PolicyExplainResponse>;
  addPolicy(rules: unknown[]): Promise<void>;
  loadPolicy(body: PolicyLoadBody): Promise<void>;

  logs(opts?: {
    afterId?: number;
    level?: LogLevel;
    source?: LogSource;
    limit?: number;
  }): Promise<LogsResponse>;
  logStream(opts?: LogStreamOptions): EventStream;

  /** Open the event stream. Returns a handle so the caller can stop following. */
  events(opts?: EventStreamOptions & EventStreamHandlers): EventStream;
}

const enc = encodeURIComponent;

function query(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

export function createClient(options: ClientOptions = {}): WireClient {
  const baseUrl = (options.baseUrl ?? '').replace(/\/$/, '');
  const doFetch = options.fetchImpl ?? globalThis.fetch;

  const headers = (): Record<string, string> =>
    options.token === undefined ? {} : { authorization: `Bearer ${options.token}` };

  async function callWithHeaders<T>(
    method: string,
    path: string,
    body?: unknown,
    asText = false,
  ): Promise<{ data: T; headers: Headers }> {
    const init: RequestInit = { method, headers: headers() };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)['content-type'] = 'application/json';
    }

    const res = await doFetch(`${baseUrl}${path}`, init);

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

  async function call<T>(method: string, path: string, body?: unknown, asText = false): Promise<T> {
    return (await callWithHeaders<T>(method, path, body, asText)).data;
  }

  return {
    baseUrl,

    health: () => call('GET', '/api/health'),
    info: () => call('GET', '/api/info'),

    adapters: () => call('GET', '/api/adapters'),
    adapter: (id) => call('GET', `/api/adapters/${enc(id)}`),
    adapterModels: (id, opts = {}) =>
      call('GET', `/api/adapters/${enc(id)}/models${query({ refresh: opts.refresh })}`),
    adapterNative: (id, opts = {}) =>
      call('GET', `/api/adapters/${enc(id)}/native${query({ cwd: opts.cwd })}`),
    adapterLogin: (id) => call('POST', `/api/adapters/${enc(id)}/login`),

    workspaces: () => call('GET', '/api/workspaces'),
    workspace: (id) => call('GET', `/api/workspaces/${enc(id)}`),
    createWorkspace: (body) => call('POST', '/api/workspaces', body),

    sessions: (filter = {}) =>
      call(
        'GET',
        `/api/sessions${query({
          adapterId: filter.adapterId,
          workspaceId: filter.workspaceId,
          state: Array.isArray(filter.state) ? filter.state.join(',') : filter.state,
          needingAttention: filter.needingAttention,
          archived: filter.archived,
        })}`,
      ),
    session: (id) => call('GET', `/api/sessions/${enc(id)}`),
    createSession: (body) => call('POST', '/api/sessions', body),
    deleteSession: (id) => call('DELETE', `/api/sessions/${enc(id)}`),
    resumeLatest: (body = {}) => call('POST', '/api/sessions/resume-latest', body),

    closeSession: (id) => call('POST', `/api/sessions/${enc(id)}/close`),
    setModel: (id, body) => call('POST', `/api/sessions/${enc(id)}/model`, body),
    setMode: (id, body) => call('POST', `/api/sessions/${enc(id)}/mode`, body),
    setConfig: (id, body) => call('POST', `/api/sessions/${enc(id)}/config`, body),
    commands: (id) => call('GET', `/api/sessions/${enc(id)}/commands`),
    fork: (id, body = {}) => call('POST', `/api/sessions/${enc(id)}/fork`, body),
    compact: (id) => call('POST', `/api/sessions/${enc(id)}/compact`),
    rollback: (id, body) => call('POST', `/api/sessions/${enc(id)}/rollback`, body),
    rename: (id, body) => call('POST', `/api/sessions/${enc(id)}/rename`, body),
    archive: (id, body = {}) => call('POST', `/api/sessions/${enc(id)}/archive`, body),
    shell: (id, body) => call('POST', `/api/sessions/${enc(id)}/shell`, body),
    stopTask: (id, taskId) => call('POST', `/api/sessions/${enc(id)}/tasks/${enc(taskId)}/stop`),
    seen: (id) => call('POST', `/api/sessions/${enc(id)}/seen`),
    interrupt: (id) => call('POST', `/api/sessions/${enc(id)}/interrupt`),
    steer: (id, body) => call('POST', `/api/sessions/${enc(id)}/steer`, body),
    resume: (id) => call('POST', `/api/sessions/${enc(id)}/resume`),
    prompt: (id, body) => call('POST', `/api/sessions/${enc(id)}/prompt`, body),
    messages: (id, opts = {}) =>
      call(
        'GET',
        `/api/sessions/${enc(id)}/messages${query({
          limit: opts.limit,
          afterSeq: opts.afterSeq,
          roles: opts.roles?.length ? opts.roles.join(',') : undefined,
        })}`,
      ),
    messagesSnapshot: async (id, opts = {}) => {
      const { data, headers: resHeaders } = await callWithHeaders<MessagesResponse>(
        'GET',
        `/api/sessions/${enc(id)}/messages${query({
          limit: opts.limit,
          afterSeq: opts.afterSeq,
          roles: opts.roles?.length ? opts.roles.join(',') : undefined,
        })}`,
      );
      const rawSeq = Number(resHeaders.get('x-dirijen-seq'));
      return { messages: data, seq: Number.isFinite(rawSeq) ? rawSeq : 0 };
    },
    nativeHistory: (id, opts = {}) =>
      call('GET', `/api/sessions/${enc(id)}/history${query({ cursor: opts.cursor, limit: opts.limit })}`),
    resumeNative: (body) => call('POST', '/api/sessions/resume-native', body),
    exportSession: (id, format = 'json') =>
      call('GET', `/api/sessions/${enc(id)}/export${query({ format })}`, undefined, true),

    attention: (filter = {}) =>
      call(
        'GET',
        `/api/attention${query({
          sessionId: filter.sessionId,
          kind: filter.kind,
          pending: filter.pending,
        })}`,
      ),
    answerAttention: (requestId, body) => call('POST', `/api/attention/${enc(requestId)}/answer`, body),

    policyExplain: (intent) => call('POST', '/api/policy/explain', intent),
    addPolicy: (rules) => call('POST', '/api/policy', rules),
    loadPolicy: (body) => call('POST', '/api/policy/load', body),

    logs: (opts = {}) =>
      call(
        'GET',
        `/api/logs${query({
          afterId: opts.afterId,
          level: opts.level,
          source: opts.source,
          limit: opts.limit,
        })}`,
      ),
    logStream: (opts = {}) => openLogStream({ ...opts, baseUrl, token: options.token, doFetch }),

    events: (opts = {}) => openEvents({ ...opts, baseUrl, token: options.token, doFetch }),
  };
}

// --- event stream ------------------------------------------------------------

export interface EventStreamOptions {
  /** Only this session's events. Omit for every session. */
  sessionId?: string;
  /**
   * `true` (default) replay from the beginning, so a cold load builds the whole
   * state from the stream. `false` starts at "now" — use it when the transcript
   * is being rebuilt from `messages()` instead.
   */
  backfill?: boolean;
}

export interface EventStreamHandlers {
  onItem?(item: StreamItem): void;
  /** A transport failure. The stream retries on its own unless it was closed. */
  onError?(error: unknown, attempt: number): void;
  onOpen?(): void;
}

export interface EventStream {
  /** Stop following. Safe to call more than once. */
  close(): void;
  /** The highest `seq` observed — the resume point, exposed for tests/diagnostics. */
  readonly lastSeq: number;
  readonly closed: boolean;
}

interface OpenEventsOptions extends EventStreamOptions, EventStreamHandlers {
  baseUrl: string;
  token: string | undefined;
  doFetch: typeof fetch;
}

export interface LogStreamOptions {
  afterId?: number;
  level?: LogLevel;
  source?: LogSource;
  limit?: number;
  onEntry?(entry: LogEntry): void;
  onError?(error: unknown, attempt: number): void;
  onOpen?(): void;
}

interface SseLoopOptions<T> {
  baseUrl: string;
  token: string | undefined;
  doFetch: typeof fetch;
  buildUrl: (cursor: number) => string;
  cursorOf: (item: T) => number;
  onItem?: ((item: T) => void) | undefined;
  onError?: ((error: unknown, attempt: number) => void) | undefined;
  onOpen?: (() => void) | undefined;
}

const MAX_BACKOFF_MS = 10_000;

function openSseStream<T>(opts: SseLoopOptions<T>): EventStream {
  const controller = new AbortController();
  // Call fetch as a bare function, NOT as `opts.doFetch(...)`. A property call
  // sets `this` to the options object, and browsers reject that with
  // "Failed to execute 'fetch' on 'Window': Illegal invocation".
  const doFetch = opts.doFetch;
  const state = { lastSeq: 0, closed: false, attempt: 0 };

  const run = async (): Promise<void> => {
    while (!state.closed) {
      const url = opts.buildUrl(state.lastSeq);
      try {
        const headers: Record<string, string> = { accept: 'text/event-stream' };
        if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;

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

/**
 * Backfill, then follow, resuming exactly where the last attempt stopped.
 *
 * The contract that makes this correct: `history()` and `subscribe()` yield the
 * same `StreamItem`, and `subscribe({ since })` is exclusive of `seq <= since`.
 * So a reconnect asks for `since=lastSeq` and receives precisely the missed tail
 * — no gap (nothing skipped) and no duplicate (nothing replayed).
 */
function openEvents(opts: OpenEventsOptions): EventStream {
  let firstAttempt = true;
  return openSseStream<StreamItem>({
    baseUrl: opts.baseUrl,
    token: opts.token,
    doFetch: opts.doFetch,
    buildUrl: (cursor) => {
      const isInitial = firstAttempt;
      firstAttempt = false;
      return `${opts.baseUrl}/api/events${query({
        sessionId: opts.sessionId,
        since: cursor > 0 ? cursor : undefined,
        backfill: isInitial && opts.backfill === false ? '0' : undefined,
      })}`;
    },
    cursorOf: (item) => item.seq,
    onItem: opts.onItem,
    onError: opts.onError,
    onOpen: opts.onOpen,
  });
}

function openLogStream(
  opts: LogStreamOptions & { baseUrl: string; token: string | undefined; doFetch: typeof fetch },
): EventStream {
  let firstAttempt = true;
  return openSseStream<LogEntry>({
    baseUrl: opts.baseUrl,
    token: opts.token,
    doFetch: opts.doFetch,
    buildUrl: (cursor) => {
      const isInitial = firstAttempt;
      firstAttempt = false;
      return `${opts.baseUrl}/api/logs/stream${query({
        afterId: cursor > 0 ? cursor : opts.afterId,
        level: opts.level,
        source: opts.source,
        limit: isInitial ? opts.limit : undefined,
      })}`;
    },
    cursorOf: (entry) => entry.id,
    onItem: opts.onEntry,
    onError: opts.onError,
    onOpen: opts.onOpen,
  });
}
