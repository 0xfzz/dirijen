/**
 * Route response wire contracts for interface C, derived from `Dirijen`.
 *
 * Types only. Re-exported from `../api.ts` so the public contract surface is
 * unchanged.
 */
import type {
  Acceptance,
  AttentionRequest,
  Command,
  Dirijen,
  LoginResult,
  PointerResolution,
  RecallConfig,
  RecallPreview,
  RecallStats,
  SessionView,
  Turn,
} from '@dirijen/protocol';

import type { DecoratedAdapterInfo } from '../adapters.ts';
import type { PromptReference } from '../prompt-reference.ts';
import type { Workspace } from './pane-workspace.ts';
import type { Message, Session } from './session.ts';

/** The awaited return type of a `Dirijen` method — the honest wire type. */
type Result<F> = F extends (...args: never[]) => Promise<infer R> ? R : never;

/** A `Dirijen` namespace, so the aliases below read as `Result<B['sessions']['get']>`. */
type B = Dirijen;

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
  /** Attention wait bound in ms for requests that set none; `0` waits for an answer. */
  attentionTimeoutMs?: number;
  /** @deprecated Use `attentionTimeoutMs`: it bounds attention waits, not turns. */
  turnTimeoutMs: number;
  adapters: AdapterSummary[];
}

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

export type SessionViewResponse = SessionView;
export type RecallPreviewResponse = RecallPreview;
export type RecallConfigResponse = RecallConfig;
export type RecallStatsResponse = RecallStats;
export type PointerResolutionResponse = PointerResolution;

/** Host-persisted toggle controlling `dirijen-openui` skill exposure and transcript rendering. */
export interface OpenUiConfig {
  readonly enabled: boolean;
}
export type OpenUiConfigResponse = OpenUiConfig;

/** `POST /api/attention/:requestId/answer` — an acceptance *value*, never an exception. */
export interface AttentionAnswerResponse {
  acceptance: Acceptance;
  requestId: string;
  sessionId: string;
}

export type AttentionListResponse = AttentionRequest[];
export type PolicyExplainResponse = Result<B['policy']['explain']>;
