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
 * `Message`/`Session`/`StreamItem` and friends are imported from `@dirijen/protocol`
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
  CompactionOutcome,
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
  PointerResolution,
  PolicyIntent,
  PromptOpts,
  QuotaWindow,
  RecallConfig,
  RecallPreview,
  RecallReference,
  RecallScope,
  RecallStats,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
  Turn,
  Usage,
  ViewPointer,
} from '@dirijen/protocol';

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

export const MAX_WORKSPACE_PANE_SESSIONS = 4;

export const PANE_GRID_TEMPLATES = [
  'single',
  'cols-2',
  'rows-2',
  'cols-3',
  'top-2-bottom-1',
  'top-1-bottom-2',
  'left-2-right-1',
  'left-1-right-2',
  'grid-2x2',
] as const;

export type PaneGridTemplate = (typeof PANE_GRID_TEMPLATES)[number];

/**
 * Built-in or plugin-registered grid template identifier. Using `(string & {})`
 * keeps literal autocomplete for built-in templates while remaining open to
 * plugin extension.
 */
export type PaneTemplateId = PaneGridTemplate | (string & {});

/** Leaf cell inside a declarative pane layout tree, bound to a zero-based slot index. */
export interface PaneLayoutLeafNode {
  readonly type: 'slot';
  readonly id: string;
  readonly slotIndex: number;
  readonly defaultSize?: number | undefined;
  readonly minSize?: number | undefined;
}

/** Nested horizontal/vertical split container inside a declarative pane layout tree. */
export interface PaneLayoutSplitNode {
  readonly type: 'split';
  readonly id: string;
  readonly orientation: 'horizontal' | 'vertical';
  readonly defaultSize?: number | undefined;
  readonly minSize?: number | undefined;
  readonly children: readonly PaneLayoutNode[];
}

export type PaneLayoutNode = PaneLayoutLeafNode | PaneLayoutSplitNode;

export interface PaneTemplatePreviewCell {
  readonly colSpan?: number | undefined;
  readonly rowSpan?: number | undefined;
}

export interface PaneTemplatePreviewSpec {
  readonly cols: number;
  readonly rows: number;
  readonly cells: readonly PaneTemplatePreviewCell[];
}

/** Declarative specification for a swappable or plugin-contributed pane grid template. */
export interface PaneTemplateSpec {
  readonly id: PaneTemplateId;
  readonly label: string;
  readonly shortLabel: string;
  readonly slotCount: number;
  readonly selectableInSetup?: boolean | undefined;
  readonly layout: PaneLayoutNode;
  readonly preview: PaneTemplatePreviewSpec;
}

export interface WorkspacePaneSettings {
  template?: PaneTemplateId;
  /** Positional slot assignments (nullable for empty drop/select grid cells). */
  slots?: Array<string | null>;
  /** Saved split percentage sizes keyed by group/slot identifier. */
  sizes?: Record<string, number>;
  /** Session ID currently expanded fullscreen inside this pane, if any. */
  maximizedSessionId?: string;
}

export interface WorkspacePane {
  id: string;
  name: string;
  sessionIds: string[];
  createdAt: number;
  settings?: WorkspacePaneSettings;
}

declare const workspaceIdBrand: unique symbol;
declare const paneIdBrand: unique symbol;

export type WorkspaceId = string & { readonly [workspaceIdBrand]: 'WorkspaceId' };
export type PaneId = string & { readonly [paneIdBrand]: 'PaneId' };

export function asWorkspaceId(value: string): WorkspaceId {
  return value as WorkspaceId;
}
export function asPaneId(value: string): PaneId {
  return value as PaneId;
}
export function isWorkspaceId(value: unknown): value is WorkspaceId {
  return typeof value === 'string' && value.length > 0;
}
export function isPaneId(value: unknown): value is PaneId {
  return typeof value === 'string' && value.length > 0;
}

export type Pane = WorkspacePane;
export type PanesListResponse = Pane[];
export type PaneResponse = Pane;

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
  panes?: WorkspacePane[];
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
  /** Omitted entries are files for backwards compatibility; directories set `'directory'`. */
  kind?: 'file' | 'directory';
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
  /** Workspace-relative path under `.ansambel/attachments/` when uploaded for a session. */
  workspacePath?: string;
}

export interface MessageSessionMention {
  sessionId: string;
  title: string;
  adapterId?: string;
}

export interface MessagePromptReference {
  id: string;
  /** Registered prompt-reference kind; plugin-defined kinds stay open. */
  kind: string;
  name: string;
  detail: string;
  path: string;
  relPath?: string;
  token?: string;
  range?: { start: number; end: number };
  context?: string;
  snippet?: string;
  /** Kind-specific structured payload sanitized by the registered kind spec. */
  data?: import('./prompt-reference.ts').PromptReferenceData;
}

export interface MessageCoordinationTarget {
  readonly referenceId: string;
  readonly kind: 'agent-session' | 'agent-profile';
  readonly label: string;
  readonly name: string;
  readonly role?: string | undefined;
  /** Agent-session targets only: the mentioned session id. */
  readonly sessionId?: string | undefined;
  /** Agent-profile targets only: the catalog profile id. */
  readonly profileId?: string | undefined;
  readonly adapterId?: string | undefined;
  readonly model?: string | null | undefined;
  readonly costTier?: 'free' | 'economy' | 'standard' | 'frontier' | undefined;
  readonly workspaceMode?: 'shared' | 'isolated' | 'readonly' | undefined;
  readonly agentOptions?:
    | import('./prompt-reference.ts').AgentAttachOptions
    | import('./prompt-reference.ts').AgentSpawnOptions
    | undefined;
}

export interface Message extends CoreMessage {
  /** Client-owned attachment metadata for user prompts staged or submitted from the web UI. */
  attachments?: MessageAttachment[];
  /** Client-owned explicitly mentioned sessions attached to a user prompt. */
  sessionMentions?: MessageSessionMention[];
  /** Client-owned explicitly mentioned files, selections, git diffs, or annotated images attached to a user prompt. */
  promptReferences?: MessagePromptReference[];
  /** Mention-intent metadata for composer delegation references; the coordinator prepares targets via CLI. */
  coordinationTargets?: MessageCoordinationTarget[];
  /** True when fallback prompt copy was generated because the user sent attachments or mentions with no prose. */
  syntheticText?: boolean;
  /**
   * Client-generated correlation id carried only by a LOCAL optimistic user
   * bubble (see `PromptBody.clientRequestId`): the live fold matches it
   * against the `clientRequestId` echoed on `prompt.submitted`/`steer.sent`
   * and drops the bubble, so server text transforms (synthetic attachment
   * text, reference digests, plugin rewrites) never duplicate the prompt.
   * Authoritative messages projected from the log do not carry it.
   */
  clientRequestId?: string;
}

export interface SessionAuthSnapshot {
  mode: string;
  account?: string;
  provider?: string;
}

export interface Session extends Omit<CoreSession, 'state'> {
  workspaceId: string;
  state: CoreSession['state'] | 'done';
  seen: boolean;
  archived?: boolean;
  titleSource?: 'user' | 'harness';
  authSnapshot?: SessionAuthSnapshot;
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
export type LogSource = 'core' | 'web' | `plugin:${string}`;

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

import type { DecoratedAdapterInfo } from './adapters.ts';

/** The subset of `DecoratedAdapterInfo` the UI needs to build a picker without probing. */
export type AdapterSummary = Pick<
  DecoratedAdapterInfo,
  | 'id'
  | 'name'
  | 'description'
  | 'tier'
  | 'source'
  | 'attention'
  | 'capabilities'
  | 'effort'
  | 'auth'
  | 'session'
  | 'iconUrls'
>;

export type AdaptersListResponse = DecoratedAdapterInfo[];
export type AdapterGetResponse = DecoratedAdapterInfo;
export type AdapterModelsResponse = Result<B['adapters']['models']>;
export type AdapterQuotaResponse = Result<B['adapters']['quota']>;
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
  panes?: WorkspacePane[];
}

export interface CreatePaneBody {
  id?: string;
  name: string;
  sessionIds?: string[];
  settings?: WorkspacePaneSettings;
}

export interface UpdatePaneBody {
  name?: string;
  sessionIds?: string[];
  settings?: WorkspacePaneSettings;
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
  /**
   * Opaque client-generated correlation id for this submission (e.g.
   * `req_<uuid>`), echoed on `prompt.submitted`/`steer.sent` so the client
   * reconciles its optimistic bubble by id regardless of server text
   * transforms. Generate one per submit; never reuse across submissions.
   */
  clientRequestId?: string;
  attachments?: PromptAttachmentInput[];
  /**
   * Composer references riding alongside `text`. `session`-kind references
   * are resolved by the server into a recall digest prepended to the prompt;
   * the visible draft text is never mutated into a wall of digest text.
   */
  references?: PromptReference[];
  /** Per-prompt recall tuning (explicit mentions only). */
  recall?: NonNullable<PromptOpts['recall']>;
}

export type SessionViewResponse = SessionView;
export type RecallPreviewResponse = RecallPreview;
export type RecallConfigResponse = RecallConfig;
export type RecallStatsResponse = RecallStats;
export type PointerResolutionResponse = PointerResolution;

export interface RecallPreviewBody {
  text?: string;
  scope?: RecallScope;
  maxSessions?: number;
  maxTokens?: number;
}

export interface ResumeLatestBody {
  adapterId?: string;
  archived?: boolean;
}

export interface ForkBody {
  title?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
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
  clientRequestId?: string;
  references?: PromptReference[];
  recall?: NonNullable<PromptOpts['recall']>;
}

export interface SetModelBody {
  model: string | null;
}

export interface SetModeBody {
  permissionMode: string | null;
}

export interface SetEffortBody {
  effort: string | null;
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
  PluginBootstrapEntry,
  PluginBootstrapResponse,
  PluginInstallBody,
  PluginInstallPreview,
  PluginInstallPreviewResponse,
  PluginInstallResponse,
  PluginListResponse,
  PluginReorderBody,
  PluginReorderResponse,
  PluginSettingsResponse,
  PluginSettingsUpdateBody,
  PluginSnapshot,
  PluginToggleResponse,
} from './plugins.ts';
export type {
  Acceptance,
  AdapterInfo,
  Attachment,
  AttentionFilter,
  AttentionOutcome,
  AttentionRequest,
  Command,
  CompactionOutcome,
  CreateSession,
  ForkOptions,
  LoginResult,
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
  MessageOpts,
  Model,
  PointerResolution,
  PolicyIntent,
  PromptOpts,
  QuotaWindow,
  RecallConfig,
  RecallPreview,
  RecallReference,
  RecallScope,
  RecallStats,
  SessionView,
  SessionViewKind,
  SessionViewOptions,
  Turn,
  Usage,
  ViewPointer,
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

/** Live pane state, multiplexed onto `/api/events` next to agent/runtime events. */
export interface PaneStreamItem {
  readonly stream: 'pane';
  readonly seq: number;
  readonly at: number;
  /** Panes are global; kept for a uniform field set with the other streams. */
  readonly sessionId: null;
  readonly paneId: string;
  readonly event:
    | { readonly type: 'pane.created' | 'pane.updated'; readonly pane: Pane }
    | { readonly type: 'pane.deleted' };
}

/** Web-level stream item: core agent/runtime events plus plugin and pane events. */
export type StreamItem = CoreStreamItem | PluginStreamItem | PaneStreamItem;
