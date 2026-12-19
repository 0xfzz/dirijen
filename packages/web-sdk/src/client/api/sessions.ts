import type {
  ArchiveBody,
  CommandsResponse,
  CompactionOutcome,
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
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

type Json = Record<string, unknown>;

export interface SessionApi {
  sessions(filter?: SessionFilter): Promise<SessionsListResponse>;
  session(id: string): Promise<SessionResponse>;
  createSession(body: Json): Promise<SessionResponse>;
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
  messages(
    id: string,
    opts?: { limit?: number; afterSeq?: number; beforeSeq?: number; roles?: string[] },
  ): Promise<MessagesResponse>;
  messagesSnapshot(
    id: string,
    opts?: { limit?: number; afterSeq?: number; beforeSeq?: number; roles?: string[] },
  ): Promise<{ messages: MessagesResponse; seq: number }>;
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
      transport.call(
        'GET',
        `/api/sessions${query({
          adapterId: filter.adapterId,
          workspaceId: filter.workspaceId,
          state: Array.isArray(filter.state) ? filter.state.join(',') : filter.state,
          needingAttention: filter.needingAttention,
          archived: filter.archived,
        })}`,
      ),
    session: (id) => transport.call('GET', `/api/sessions/${enc(id)}`),
    createSession: (body) => transport.call('POST', '/api/sessions', body),
    deleteSession: (id) => transport.call('DELETE', `/api/sessions/${enc(id)}`),
    resumeLatest: (body = {}) => transport.call('POST', '/api/sessions/resume-latest', body),

    closeSession: (id) => transport.call('POST', `/api/sessions/${enc(id)}/close`),
    setModel: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/model`, body),
    setMode: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/mode`, body),
    setEffort: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/effort`, body),
    setConfig: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/config`, body),
    commands: (id) => transport.call('GET', `/api/sessions/${enc(id)}/commands`),
    mcpServers: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/mcp${query({ refresh: opts.refresh ? 1 : undefined })}`,
      ),
    prepareSession: (id, opts = {}) =>
      transport.call(
        'POST',
        `/api/sessions/${enc(id)}/prepare${query({ warmup: opts.warmup ? 1 : undefined })}`,
      ),
    fork: (id, body = {}) => transport.call('POST', `/api/sessions/${enc(id)}/fork`, body),
    compact: (id) => transport.call<CompactionOutcome>('POST', `/api/sessions/${enc(id)}/compact`),
    rollback: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/rollback`, body),
    rename: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/rename`, body),
    archive: (id, body = {}) => transport.call('POST', `/api/sessions/${enc(id)}/archive`, body),
    setWorkspace: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/workspace`, body),
    shell: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/shell`, body),
    stopTask: (id, taskId) => transport.call('POST', `/api/sessions/${enc(id)}/tasks/${enc(taskId)}/stop`),
    seen: (id) => transport.call('POST', `/api/sessions/${enc(id)}/seen`),
    interrupt: (id) => transport.call('POST', `/api/sessions/${enc(id)}/interrupt`),
    steer: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/steer`, body),
    resume: (id) => transport.call('POST', `/api/sessions/${enc(id)}/resume`),
    prompt: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/prompt`, body),
    view: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/view${query({
          view: opts.view,
          grep: opts.grep,
          query: opts.query,
          lines: opts.lines,
          maxTokens: opts.maxTokens,
        })}`,
      ),
    recallPreview: (id, body) => transport.call('POST', `/api/sessions/${enc(id)}/recall/preview`, body),
    recallConfig: () => transport.call('GET', '/api/recall/config'),
    updateRecallConfig: (body) => transport.call('PUT', '/api/recall/config', body),
    rebuildRecallIndex: () => transport.call('POST', '/api/recall/rebuild', {}),
    resolvePointer: (sessionId, startLine, endLine, projectionHeadSeq) =>
      transport.call('POST', `/api/sessions/${enc(sessionId)}/pointer`, {
        startLine,
        endLine,
        ...(projectionHeadSeq !== undefined ? { projectionHeadSeq } : {}),
      }),
    messages: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/messages${query({
          limit: opts.limit,
          afterSeq: opts.afterSeq,
          beforeSeq: opts.beforeSeq,
          roles: opts.roles?.length ? opts.roles.join(',') : undefined,
        })}`,
      ),
    messagesSnapshot: async (id, opts = {}) => {
      const { data, headers } = await transport.callWithHeaders<MessagesResponse>(
        'GET',
        `/api/sessions/${enc(id)}/messages${query({
          limit: opts.limit,
          afterSeq: opts.afterSeq,
          beforeSeq: opts.beforeSeq,
          roles: opts.roles?.length ? opts.roles.join(',') : undefined,
        })}`,
      );
      const rawSeq = Number(headers.get('x-dirijen-seq'));
      return { messages: data, seq: Number.isFinite(rawSeq) ? rawSeq : 0 };
    },
    nativeHistory: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/history${query({ cursor: opts.cursor, limit: opts.limit })}`,
      ),
    resumeNative: (body) => transport.call('POST', '/api/sessions/resume-native', body),
    exportSession: (id, format = 'json') =>
      transport.call('GET', `/api/sessions/${enc(id)}/export${query({ format })}`, undefined, true),
    getDraft: (id) => transport.call('GET', `/api/sessions/${enc(id)}/draft`),
    saveDraft: (id, body) => transport.call('PUT', `/api/sessions/${enc(id)}/draft`, body),
    deleteDraft: (id) => transport.call('DELETE', `/api/sessions/${enc(id)}/draft`),
    promptHistory: (opts = {}) =>
      transport.call(
        'GET',
        `/api/prompts/history${query({
          sessionId: opts.sessionId,
          workspaceId: opts.workspaceId,
          q: opts.q,
          limit: opts.limit,
        })}`,
      ),
  };
}
