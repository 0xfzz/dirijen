import type {
  ArchiveBody,
  CommandsResponse,
  CompactionOutcome,
  CreateSession,
  ForkBody,
  McpStatusResponse,
  MessagesResponse,
  NativeHistoryResponse,
  PointerResolutionResponse,
  PromptAccepted,
  PromptBody,
  PromptHistoryResponse,
  RecallConfigResponse,
  RecallPreviewBody,
  RecallPreviewResponse,
  RecallStatsResponse,
  RenameBody,
  ResumeLatestBody,
  RollbackBody,
  SessionDraft,
  SessionFilter,
  SessionResponse,
  SessionsListResponse,
  SessionViewResponse,
  SetConfigBody,
  SetEffortBody,
  SetModeBody,
  SetModelBody,
  SetSessionWorkspaceBody,
  ShellBody,
  SteerBody,
  UpdateSessionDraftBody,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import {
  commandsDecoder,
  compactionOutcomeDecoder,
  mcpStatusDecoder,
  messagesDecoder,
  nativeHistoryDecoder,
  pointerResolutionDecoder,
  promptAcceptedDecoder,
  promptHistoryDecoder,
  recallConfigDecoder,
  recallPreviewDecoder,
  recallStatsDecoder,
  sessionDecoder,
  sessionDraftDecoder,
  sessionsListDecoder,
  viewDecoder,
} from '../runtime/wire-core-schemas.ts';
import { decodeText, decodeVoid } from '../runtime/wire-decode.ts';
import type { QueryParams } from '../runtime/wire-url.ts';
import { apiCall, apiCallWithHeaders } from './call.ts';

export type CreateSessionBody = CreateSession & { workspaceId?: string };

export interface MessagesQueryOptions {
  limit?: number;
  afterSeq?: number;
  beforeSeq?: number;
  roles?: string[];
}

export interface MessagesSnapshotResponse {
  messages: MessagesResponse;
  seq: number;
  truncated?: boolean;
}

/** Response headers emitted by `GET /api/sessions/:id/messages` for snapshots. */
export const MESSAGES_SEQ_HEADER = 'x-dirijen-seq';
export const MESSAGES_TRUNCATED_HEADER = 'x-dirijen-truncated';

/** Shared query builder for `messages()` and `messagesSnapshot()`. */
export function messagesQuery(opts: MessagesQueryOptions = {}): QueryParams {
  return {
    limit: opts.limit,
    afterSeq: opts.afterSeq,
    beforeSeq: opts.beforeSeq,
    roles: opts.roles?.length ? opts.roles.join(',') : undefined,
  };
}

export interface SessionApi {
  sessions(filter?: SessionFilter): Promise<SessionsListResponse>;
  session(id: string): Promise<SessionResponse>;
  createSession(body: CreateSessionBody): Promise<SessionResponse>;
  deleteSession(id: string): Promise<void>;
  resumeLatest(body?: ResumeLatestBody): Promise<SessionResponse>;

  closeSession(id: string): Promise<void>;
  setModel(id: string, body: SetModelBody): Promise<SessionResponse>;
  setMode(id: string, body: SetModeBody): Promise<SessionResponse>;
  setEffort(id: string, body: SetEffortBody): Promise<SessionResponse>;
  setConfig(id: string, body: SetConfigBody): Promise<SessionResponse>;
  commands(id: string): Promise<CommandsResponse>;
  mcpServers(id: string, opts?: { refresh?: boolean }): Promise<McpStatusResponse>;
  prepareSession(id: string, opts?: { warmup?: boolean }): Promise<SessionResponse>;
  fork(id: string, body?: ForkBody): Promise<SessionResponse>;
  /** Resolves with what the harness reported, so the caller can say what happened. */
  compact(id: string): Promise<CompactionOutcome>;
  rollback(id: string, body: RollbackBody): Promise<void>;
  rename(id: string, body: RenameBody): Promise<SessionResponse>;
  archive(id: string, body?: ArchiveBody): Promise<SessionResponse>;
  setWorkspace(id: string, body: SetSessionWorkspaceBody): Promise<SessionResponse>;
  shell(id: string, body: ShellBody): Promise<void>;
  stopTask(id: string, taskId: string): Promise<void>;
  seen(id: string): Promise<SessionResponse>;
  interrupt(id: string): Promise<void>;
  steer(id: string, body: SteerBody): Promise<void>;
  resume(id: string): Promise<SessionResponse>;
  prompt(id: string, body: PromptBody): Promise<PromptAccepted>;
  /** Compile a VCC-style transcript view with stable pointers. */
  view(
    id: string,
    opts?: {
      view?: string;
      grep?: string;
      query?: string;
      lines?: string;
      contextLines?: number;
      cursor?: string;
      maxTokens?: number;
    },
  ): Promise<SessionViewResponse>;
  recallPreview(id: string, body: RecallPreviewBody): Promise<RecallPreviewResponse>;
  recallConfig(): Promise<RecallConfigResponse>;
  updateRecallConfig(body: RecallConfigResponse): Promise<RecallConfigResponse>;
  rebuildRecallIndex(): Promise<RecallStatsResponse>;
  resolvePointer(
    sessionId: string,
    startLine: number,
    endLine: number,
    projectionHeadSeq?: number,
  ): Promise<PointerResolutionResponse>;
  messages(id: string, opts?: MessagesQueryOptions): Promise<MessagesResponse>;
  messagesSnapshot(id: string, opts?: MessagesQueryOptions): Promise<MessagesSnapshotResponse>;
  nativeHistory(id: string, opts?: { cursor?: string; limit?: number }): Promise<NativeHistoryResponse>;
  resumeNative(body: {
    adapterId: string;
    nativeId: string;
    cwd: string;
    workspaceId: string;
    title?: string;
  }): Promise<SessionResponse>;
  exportSession(id: string, format?: 'json' | 'markdown'): Promise<string>;
  getDraft(id: string): Promise<SessionDraft>;
  saveDraft(id: string, body: UpdateSessionDraftBody): Promise<SessionDraft>;
  deleteDraft(id: string): Promise<void>;
  promptHistory(opts?: {
    sessionId?: string;
    workspaceId?: string;
    q?: string;
    limit?: number;
  }): Promise<PromptHistoryResponse>;
}

export function createSessionApi(transport: HttpTransport): SessionApi {
  return {
    sessions: (filter = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/sessions',
        query: {
          adapterId: filter.adapterId,
          workspaceId: filter.workspaceId,
          state: Array.isArray(filter.state) ? filter.state.join(',') : filter.state,
          needingAttention: filter.needingAttention,
          archived: filter.archived,
        },
        decode: sessionsListDecoder,
      }),
    session: (id) =>
      apiCall(transport, { method: 'GET', path: `/api/sessions/${enc(id)}`, decode: sessionDecoder }),
    createSession: (body) =>
      apiCall(transport, { method: 'POST', path: '/api/sessions', body, decode: sessionDecoder }),
    deleteSession: (id) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/sessions/${enc(id)}`,
        decode: decodeVoid,
      }),
    resumeLatest: (body = {}) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/sessions/resume-latest',
        body,
        decode: sessionDecoder,
      }),

    closeSession: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/close`,
        decode: decodeVoid,
      }),
    setModel: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/model`,
        body,
        decode: sessionDecoder,
      }),
    setMode: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/mode`,
        body,
        decode: sessionDecoder,
      }),
    setEffort: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/effort`,
        body,
        decode: sessionDecoder,
      }),
    setConfig: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/config`,
        body,
        decode: sessionDecoder,
      }),
    commands: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/commands`,
        decode: commandsDecoder,
      }),
    mcpServers: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/mcp`,
        query: { refresh: opts.refresh ? 1 : undefined },
        decode: mcpStatusDecoder,
      }),
    prepareSession: (id, opts = {}) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/prepare`,
        query: { warmup: opts.warmup ? 1 : undefined },
        decode: sessionDecoder,
      }),
    fork: (id, body = {}) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/fork`,
        body,
        decode: sessionDecoder,
      }),
    compact: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/compact`,
        decode: compactionOutcomeDecoder,
      }),
    rollback: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/rollback`,
        body,
        decode: decodeVoid,
      }),
    rename: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/rename`,
        body,
        decode: sessionDecoder,
      }),
    archive: (id, body = {}) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/archive`,
        body,
        decode: sessionDecoder,
      }),
    setWorkspace: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/workspace`,
        body,
        decode: sessionDecoder,
      }),
    shell: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/shell`,
        body,
        decode: decodeVoid,
      }),
    stopTask: (id, taskId) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/tasks/${enc(taskId)}/stop`,
        decode: decodeVoid,
      }),
    seen: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/seen`,
        decode: sessionDecoder,
      }),
    interrupt: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/interrupt`,
        decode: decodeVoid,
      }),
    steer: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/steer`,
        body,
        decode: decodeVoid,
      }),
    resume: (id) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/resume`,
        decode: sessionDecoder,
      }),
    prompt: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/prompt`,
        body,
        decode: promptAcceptedDecoder,
      }),
    view: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/view`,
        query: {
          view: opts.view,
          grep: opts.grep,
          query: opts.query,
          lines: opts.lines,
          contextLines: opts.contextLines,
          cursor: opts.cursor,
          maxTokens: opts.maxTokens,
        },
        decode: viewDecoder,
      }),
    recallPreview: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(id)}/recall/preview`,
        body,
        decode: recallPreviewDecoder,
      }),
    recallConfig: () =>
      apiCall(transport, { method: 'GET', path: '/api/recall/config', decode: recallConfigDecoder }),
    updateRecallConfig: (body) =>
      apiCall(transport, {
        method: 'PUT',
        path: '/api/recall/config',
        body,
        decode: recallConfigDecoder,
      }),
    rebuildRecallIndex: () =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/recall/rebuild',
        body: {},
        decode: recallStatsDecoder,
      }),
    resolvePointer: (sessionId, startLine, endLine, projectionHeadSeq) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/sessions/${enc(sessionId)}/pointer`,
        body: {
          startLine,
          endLine,
          ...(projectionHeadSeq !== undefined ? { projectionHeadSeq } : {}),
        },
        decode: pointerResolutionDecoder,
      }),
    messages: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/messages`,
        query: messagesQuery(opts),
        decode: messagesDecoder,
      }),
    messagesSnapshot: async (id, opts = {}) => {
      const { data, headers } = await apiCallWithHeaders<MessagesResponse>(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/messages`,
        query: messagesQuery(opts),
        decode: messagesDecoder,
      });
      const rawSeq = Number(headers.get(MESSAGES_SEQ_HEADER));
      return {
        messages: data,
        seq: Number.isFinite(rawSeq) ? rawSeq : 0,
        ...(headers.get(MESSAGES_TRUNCATED_HEADER) === '1' ? { truncated: true } : {}),
      };
    },
    nativeHistory: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/history`,
        query: { cursor: opts.cursor, limit: opts.limit },
        decode: nativeHistoryDecoder,
      }),
    resumeNative: (body) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/sessions/resume-native',
        body,
        decode: sessionDecoder,
      }),
    exportSession: (id, format = 'json') =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/export`,
        query: { format },
        asText: true,
        decode: decodeText,
      }),
    getDraft: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/draft`,
        decode: sessionDraftDecoder,
      }),
    saveDraft: (id, body) =>
      apiCall(transport, {
        method: 'PUT',
        path: `/api/sessions/${enc(id)}/draft`,
        body,
        decode: sessionDraftDecoder,
      }),
    deleteDraft: (id) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/sessions/${enc(id)}/draft`,
        decode: decodeVoid,
      }),
    promptHistory: (opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/prompts/history',
        query: {
          sessionId: opts.sessionId,
          workspaceId: opts.workspaceId,
          q: opts.q,
          limit: opts.limit,
        },
        decode: promptHistoryDecoder,
      }),
  };
}
