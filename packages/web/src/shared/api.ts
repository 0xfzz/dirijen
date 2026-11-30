/**
 * Interface C — the wire schema the server and the browser both agree on.
 *
 * **Types only.** This module is imported by both halves, so it must not carry
 * runtime weight the browser cannot pay for. It imports nothing but `type`s, so
 * it erases completely at build time.
 *
 * The types here are **derived from `Dirijen` itself** rather than re-declared.
 * That is the mechanical-map rule (§PLAN §6) made structural: a route's response
 * type is literally the return type of the one core method behind it, so the wire
 * cannot silently drift from interface B. If core changes a return type, this
 * file changes with it and the compiler says so.
 *
 * `Message`/`Session`/`StreamItem` and friends are imported from `@dirijen/core`
 * for the same reason — a second copy of a core shape is a second thing to keep
 * in step, and the whole point of `web` is that there is only one.
 */
import type {
  Acceptance,
  AdapterInfo,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  Command,
  Session as CoreSession,
  CreateSession,
  Dirijen,
  ForkOptions,
  LoginResult,
  Message,
  MessageOpts,
  Model,
  PolicyIntent,
  PromptOpts,
  StreamItem,
  Turn,
} from '@dirijen/core';

export interface Workspace {
  id: string;
  name: string;
  cwd: string;
  createdAt: number;
}

export interface Session extends Omit<CoreSession, 'state'> {
  workspaceId: string;
  state: CoreSession['state'] | 'done';
  seen: boolean;
  archived?: boolean;
  titleSource?: 'user' | 'harness';
}

export interface SessionFilter {
  adapterId?: string;
  workspaceId?: string;
  state?: Session['state'] | Session['state'][];
  parentSessionId?: string | null;
  needingAttention?: boolean;
  archived?: boolean;
}

// --- derivation helpers ------------------------------------------------------

/** The awaited return type of a `Dirijen` method — the honest wire type. */
type Result<F> = F extends (...args: never[]) => Promise<infer R> ? R : never;

/** A `Dirijen` namespace, so the aliases below read as `Result<B['sessions']['get']>`. */
type B = Dirijen;

/**
 * Core's `Block` union, recovered from the public entrypoint: the entrypoint
 * exports `Message` but not `Block`, and a second declaration here would be a
 * copy. `blocks[number]` is the union itself.
 */
export type Block = Message['blocks'][number];
export type MessageRole = Message['role'];

/** The full transcript block vocabulary the UI must render (13 variants). */
export type BlockType = Block['type'];

// --- response types, one per route -------------------------------------------

export interface HealthInfo {
  ok: boolean;
  version: string;
  startedAt: number;
  uptimeMs: number;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSource = 'core' | 'web';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  source: LogSource;
  message: string;
  data?: Record<string, unknown>;
}

export interface LogsResponse {
  entries: LogEntry[];
  lastId: number;
}

/** `GET /api/info` — the server's own facts plus a trimmed adapter list. */
export interface ServerInfo {
  name: string;
  version: string;
  contractVersion: number;
  startedAt: number;
  cwd: string;
  turnTimeoutMs: number;
  adapters: AdapterSummary[];
}

/** The subset of `AdapterInfo` the UI needs to build a picker without probing. */
export type AdapterSummary = Pick<
  AdapterInfo,
  'id' | 'name' | 'tier' | 'source' | 'attention' | 'capabilities' | 'auth'
>;

export type AdaptersListResponse = Result<B['adapters']['list']>;
export type AdapterGetResponse = Result<B['adapters']['get']>;
export type AdapterModelsResponse = Result<B['adapters']['models']>;
export type AdapterNativeResponse = Result<B['adapters']['listNative']>;
export type LoginResponse = LoginResult;

export type WorkspaceCreateResponse = Workspace;
export type WorkspacesListResponse = Workspace[];

export type SessionsListResponse = Session[];
export type SessionResponse = Session;
export type PromptAccepted = {
  sessionId: string;
  /** Present when the turn started now. */
  turnId?: string;
  /** Present when the prompt was queued behind a running turn (`onBusy: 'queue'`). */
  queued?: boolean;
  accepted: true;
  state: Session['state'];
};

export type CommandsResponse = Command[];
export type MessagesResponse = Message[];
export type NativeHistoryResponse = Result<B['sessions']['nativeHistory']>;
export type TurnResponse = Turn;

/** `POST /api/attention/:requestId/answer` — an acceptance *value*, never an exception. */
export interface AttentionAnswerResponse {
  acceptance: Acceptance;
  requestId: string;
  sessionId: string;
}

export type AttentionListResponse = AttentionRequest[];
export type PolicyExplainResponse = Result<B['policy']['explain']>;

// --- request bodies ----------------------------------------------------------

export interface CreateWorkspaceBody {
  cwd: string;
  name?: string;
}

export interface PromptBody {
  text: string;
  interactive?: boolean;
  timeoutMs?: number;
  effort?: string;
  onBusy?: NonNullable<PromptOpts['onBusy']>;
}

export interface ResumeLatestBody {
  adapterId?: string;
  archived?: boolean;
}

export interface ForkBody {
  title?: string;
  model?: string;
  permissionMode?: string;
  onNoAnswer?: ForkOptions['onNoAnswer'];
}

export interface RollbackBody {
  turnId: string;
}

export interface RenameBody {
  title: string;
}

export interface ArchiveBody {
  archived?: boolean;
}

export interface ShellBody {
  command: string;
}

export interface SteerBody {
  text: string;
}

export interface SetModelBody {
  model: string | null;
}

export interface SetModeBody {
  permissionMode: string | null;
}

export interface SetConfigBody {
  optionId: string;
  value: string | boolean;
}

export interface AttentionAnswerBody {
  optionId?: string;
  answers?: Record<string, string | string[]>;
  type?: AttentionOutcome['type'];
  values?: Record<string, unknown>;
  sessionId?: string;
  generation?: number;
}

export interface PolicyLoadBody {
  file: string;
}

// --- errors ------------------------------------------------------------------

/**
 * The one error shape on the wire. Core errors keep their `code`; the status was
 * chosen by `src/server/http.ts` from that code (never from the message).
 *
 * The UI renders `message` and `hint` as text (FR-7): `hint` is core's own
 * remediation advice, which is why `web` never invents one.
 */
export interface WireErrorBody {
  error: {
    code: string;
    message: string;
    hint?: string;
  };
}

// --- re-exports the client and UI want by name --------------------------------

export type {
  Acceptance,
  AdapterInfo,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  Command,
  CreateSession,
  ForkOptions,
  LoginResult,
  Message,
  MessageOpts,
  Model,
  PolicyIntent,
  PromptOpts,
  StreamItem,
  Turn,
};
