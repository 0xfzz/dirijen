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
  Attachment,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  Command,
  Message as CoreMessage,
  Session as CoreSession,
  StreamItem as CoreStreamItem,
  CreateSession,
  Dirijen,
  ForkOptions,
  LoginResult,
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
  MessageOpts,
  Model,
  PolicyIntent,
  PromptOpts,
  Turn,
  Usage,
} from '@dirijen/core';

export interface Subworkspace {
  /** Normalized folder path on disk for this root folder or linked git worktree. */
  cwd: string;
  /** Short display label (git branch for a linked worktree, or folder basename). */
  name: string;
  /** Whether this entry is a directly attached folder or a discovered linked git worktree. */
  kind: 'folder' | 'worktree';
  /** Repository primary worktree root when inside a git repository. */
  repoRoot?: string;
  /** Checked-out branch name when inside a git worktree on a branch. */
  branch?: string;
  /** True when HEAD is detached in git. */
  detached?: boolean;
  /** True when this path is git's main working tree for its repository. */
  isMainWorktree?: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
}

export interface FsDirEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
  isWorktree: boolean;
}

export interface FsDirsResponse {
  path: string;
  parent: string | null;
  home: string;
  entries: FsDirEntry[];
}

export interface FsFileEntry {
  name: string;
  relPath: string;
  mentionPath: string;
  fullPath: string;
  rootLabel?: string;
}

export interface FsFilesResponse {
  root: string;
  query: string;
  files: FsFileEntry[];
  truncated: boolean;
}

export interface MessageAttachment {
  id?: string;
  name: string;
  mediaType?: string;
  size?: number;
  previewUrl?: string;
  uri?: string;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  uri: string;
  previewUrl: string;
}

export interface Message extends CoreMessage {
  /** Client-owned attachment metadata for user prompts staged or submitted from the web UI. */
  attachments?: MessageAttachment[];
  /** True when fallback prompt copy was generated because the user sent attachments with no prose. */
  syntheticText?: boolean;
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
  'id' | 'name' | 'tier' | 'source' | 'attention' | 'capabilities' | 'auth' | 'session'
>;

export type AdaptersListResponse = Result<B['adapters']['list']>;
export type AdapterGetResponse = Result<B['adapters']['get']>;
export type AdapterModelsResponse = Result<B['adapters']['models']>;
export type AdapterNativeResponse = Result<B['adapters']['listNative']>;
export type LoginResponse = LoginResult;

import type { PromptReference } from './prompt-reference.ts';

export type WorkspaceCreateResponse = Workspace;
export type WorkspacesListResponse = Workspace[];

export interface SessionDraft {
  sessionId: string;
  text: string;
  references: PromptReference[];
  updatedAt: number;
}

export interface PromptHistoryEntry {
  id: number;
  sessionId: string | null;
  workspaceId: string;
  text: string;
  createdAt: number;
}

export type PromptHistoryResponse = PromptHistoryEntry[];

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
export type McpStatusResponse = Result<B['sessions']['mcpServers']>;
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
  name: string;
}

export interface UpdateWorkspaceBody {
  name?: string;
}

export interface CreateWorktreeBody {
  /** Path of a git folder belonging to the workspace (defaults to the workspace's first git folder). */
  repoCwd?: string;
  /** New branch name to create and check out in the new worktree. */
  branch: string;
  /** Optional starting point ref (e.g. `main`). */
  baseBranch?: string;
}

export interface DeleteWorktreeBody {
  worktreeCwd: string;
  force?: boolean;
}

export interface PromptAttachmentInput {
  id?: string;
  uri?: string;
  name?: string;
  mediaType?: string;
}

export interface PromptBody {
  text?: string;
  interactive?: boolean;
  timeoutMs?: number;
  effort?: string;
  onBusy?: NonNullable<PromptOpts['onBusy']>;
  attachments?: PromptAttachmentInput[];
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

export interface SetSessionWorkspaceBody {
  workspaceId: string;
}

export interface UpdateSessionDraftBody {
  text: string;
  references?: PromptReference[];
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

export interface AuthStatusResponse {
  authEnabled: boolean;
  authenticated: boolean;
  expiresAt?: number;
}

export interface AuthLoginBody {
  password: string;
  tokenDelivery?: 'cookie' | 'json';
}

export interface AuthTokenResponse {
  accessToken: string;
  expiresAt: number;
  expiresInSeconds: number;
}

export interface AuthJsonTokenResponse extends AuthTokenResponse {
  refreshToken: string;
  refreshExpiresAt: number;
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

export type { FileKind } from './file-kind.ts';
export type {
  GitPanelBlobOutcome,
  GitPanelCommit,
  GitPanelFileRow,
  GitPanelHistoryOutcome,
  GitPanelMode,
  GitPanelPatchesOutcome,
  GitPanelPatchFragment,
  GitPanelPatchOutcome,
  GitPanelScope,
  GitPanelSide,
  GitPanelStatusOutcome,
  GitPanelViewMode,
  SessionDirEntry,
  SessionFilesListData,
  SessionFilesSearchData,
  SessionFilesTextData,
} from './git-types.ts';
export type {
  Acceptance,
  AdapterInfo,
  Attachment,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  Command,
  CreateSession,
  ForkOptions,
  LoginResult,
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
  MessageOpts,
  Model,
  PolicyIntent,
  PromptOpts,
  Turn,
  Usage,
};

/** A plugin-multiplexed event delivered over the existing `/api/events` SSE stream. */
export interface PluginStreamItem {
  readonly stream: 'plugin';
  readonly seq: number;
  readonly at: number;
  readonly sessionId: string | null;
  readonly pluginId: string;
  readonly event: {
    readonly type: string;
    readonly data?: unknown;
  };
}

/** Web-level stream item: core agent/runtime events plus plugin events. */
export type StreamItem = CoreStreamItem | PluginStreamItem;
