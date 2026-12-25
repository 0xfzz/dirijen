/**
 * DIRECT — exercises every browser domain API port under
 * `packages/web-sdk/src/client/api/`: `adapters.ts`, `attachments.ts`,
 * `attention.ts`, `auth.ts`, `coordination.ts`, `events.ts`, `files.ts`,
 * `git.ts`, `index.ts`, `logs.ts`, `panes.ts`, `plugins.ts`, `policy.ts`,
 * `sessions.ts`, `system.ts`, `workspaces.ts`.
 *
 * A fake `HttpTransport` records every method/path/body/asText/decode/upload/
 * tokenizedUrl/openSseStream call (and token/logout/session side effects), so
 * the model checks declarative request construction, query encoding/omission,
 * body shaping, endpoint selection, decoder binding, and composed-client
 * bootstrap overload dispatch without network I/O.
 *
 * State: `lastCase` selects one of 12 domain scenarios; `caseHolds` records
 * the asynchronously evaluated result (one-time evaluation from the initial
 * state).
 * Bounds: fixed literal arguments/paths and one fake transport per scenario.
 * Properties: adapters/attachments/attention/auth requests and auth token
 * side effects; coordination/fixes command + run/state/participant/message/
 * journal endpoints; events/logs SSE URL builders with initial backfill/limit
 * and cursor resume rules; files/git query and repeated path encoding;
 * panes/policy/workspaces/plugins requests; sessions lifecycle query/body/
 * header snapshot/text export; system endpoints; `createClient` composition
 * and `bootstrap` overload routing.
 * Exclusions: real HTTP/stream I/O (modeled via fake transport/transport
 * model), UI consumers, timestamp/Date.now values.
 */

import {
  createAdapterApi,
  createAttachmentsApi,
  createAttentionApi,
  createAuthApi,
  createClient,
  createCoordinationApi,
  createEventsApi,
  createFilesApi,
  createGitApi,
  createLogsApi,
  createPaneApi,
  createPluginsApi,
  createPolicyApi,
  createSessionApi,
  createSystemApi,
  createWorkspaceApi,
} from '../src/client/api/index.ts';
import type { HttpTransport } from '../src/client/runtime/http-transport.ts';
import {
  attentionAnswerDecoder,
  attentionListDecoder,
  authStatusDecoder,
  authTokenResponseDecoder,
  commandsDecoder,
  compactionOutcomeDecoder,
  fsDirsDecoder,
  fsFilesDecoder,
  healthDecoder,
  logEntryDecoder,
  loginResultDecoder,
  logsResponseDecoder,
  mcpStatusDecoder,
  messagesDecoder,
  nativeHistoryDecoder,
  paneDecoder,
  panesDecoder,
  pointerResolutionDecoder,
  policyDecisionDecoder,
  promptAcceptedDecoder,
  promptHistoryDecoder,
  recallConfigDecoder,
  recallPreviewDecoder,
  recallStatsDecoder,
  sessionDecoder,
  sessionDraftDecoder,
  sessionsListDecoder,
  uploadedAttachmentDecoder,
  viewDecoder,
  workspaceDecoder,
  workspacesDecoder,
} from '../src/client/runtime/wire-core-schemas.ts';
import { decodeText, decodeVoid } from '../src/client/runtime/wire-decode.ts';
import {
  adapterCatalogDecoder,
  adapterCommandsDecoder,
  adapterDecoder,
  adapterInstallPreviewDecoder,
  adapterInstallResponseDecoder,
  adapterIntegrationInstallDecoder,
  adapterIntegrationsDecoder,
  adapterMcpServersDecoder,
  adapterModelsDecoder,
  adapterNativeDecoder,
  adapterQuotaDecoder,
  adaptersListDecoder,
  adapterToggleDecoder,
  pluginBootstrapDecoder,
  pluginInstallDecoder,
  pluginInstallPreviewDecoder,
  pluginKvDeleteDecoder,
  pluginKvGetDecoder,
  pluginKvPutDecoder,
  pluginListDecoder,
  pluginReorderDecoder,
  pluginSettingsDecoder,
  pluginToggleDecoder,
  removedDecoder,
} from '../src/client/runtime/wire-domain-schemas.ts';
import {
  bootstrapDecoder,
  coordinationCatalogDecoder,
  coordinationCatalogGetDecoder,
  coordinationDeletedDecoder,
  coordinationDiscoverDecoder,
  coordinationEntryDecoder,
  coordinationIntegrateDecoder,
  coordinationJournalDecoder,
  coordinationJournalEventDecoder,
  coordinationMessageDecoder,
  coordinationMessagesDecoder,
  coordinationParticipantCancelDecoder,
  coordinationParticipantDetailDecoder,
  coordinationParticipantsDecoder,
  coordinationRecommendDecoder,
  coordinationRemovedDecoder,
  coordinationRunDecoder,
  coordinationRunsDecoder,
  coordinationSnapshotDecoder,
  coordinationStateGetDecoder,
  coordinationStateListDecoder,
  coordinationStatePutDecoder,
  coordinationWorkspaceDiffDecoder,
  filesListDecoder,
  filesSearchDecoder,
  filesTextDecoder,
  gitBlobDecoder,
  gitContextDecoder,
  gitHistoryDecoder,
  gitPatchDecoder,
  gitStatusDecoder,
  serverInfoDecoder,
  streamItemDecoder,
  worktreeCreateDecoder,
} from '../src/client/runtime/wire-feature-schemas.ts';

type CaseId =
  | 'adapters_api'
  | 'attachments_api'
  | 'attention_auth_api'
  | 'coordination_api'
  | 'events_logs_api'
  | 'files_git_api'
  | 'panes_policy_workspaces_api'
  | 'plugins_api'
  | 'sessions_api_a'
  | 'sessions_api_b'
  | 'system_api'
  | 'client_composition';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

interface RecordedCall {
  readonly kind: 'call' | 'callWithHeaders' | 'upload';
  readonly method?: string;
  readonly path: string;
  readonly body?: unknown;
  readonly asText?: boolean | undefined;
  readonly decode?: ((value: unknown) => unknown) | undefined;
  readonly mediaType?: string;
  readonly file?: unknown;
}

interface RecordedSse {
  readonly decode?: ((value: unknown) => unknown) | undefined;
  readonly buildUrl: (cursor: number) => string;
  readonly cursorOf: (item: unknown) => number;
  readonly onItem?: ((item: unknown) => void) | undefined;
  readonly onError?: ((error: unknown, attempt: number) => void) | undefined;
  readonly onOpen?: (() => void) | undefined;
}

interface FakeTransportState {
  nextResult: unknown;
  headers: ReadonlyMap<string, string>;
  sessionId: string | null;
  refreshResult: boolean;
  notifyCount: number;
  tokenSets: Array<{ token: string | null; expiresAt: number | null | undefined }>;
  tokenizedUrls: string[];
  sseOptions: RecordedSse[];
  calls: RecordedCall[];
  closedStreams: number;
}

const createFakeTransport = (options: { readonly failCalls?: boolean } = {}) => {
  const state: FakeTransportState = {
    nextResult: { id: 'sentinel' },
    headers: new Map(),
    sessionId: null,
    refreshResult: false,
    notifyCount: 0,
    tokenSets: [],
    tokenizedUrls: [],
    sseOptions: [],
    calls: [],
    closedStreams: 0,
  };
  const fakeStream = {
    close: () => {
      state.closedStreams += 1;
    },
    lastSeq: 0,
    closed: false,
  };
  const api = {
    baseUrl: 'http://fake',
    call: async (
      method: string,
      path: string,
      body?: unknown,
      asText?: boolean,
      opts?: { decode?: (value: unknown) => unknown },
    ) => {
      state.calls.push({ kind: 'call', method, path, body, asText, decode: opts?.decode });
      if (options.failCalls === true) throw new Error('logout failed');
      return state.nextResult;
    },
    callWithHeaders: async (
      method: string,
      path: string,
      body?: unknown,
      asText?: boolean,
      opts?: { decode?: (value: unknown) => unknown },
    ) => {
      state.calls.push({ kind: 'callWithHeaders', method, path, body, asText, decode: opts?.decode });
      return { data: state.nextResult, headers: state.headers };
    },
    upload: async (
      path: string,
      file: unknown,
      mediaType: string,
      opts?: { decode?: (value: unknown) => unknown },
    ) => {
      state.calls.push({ kind: 'upload', path, file, mediaType, decode: opts?.decode });
      return state.nextResult;
    },
    tokenizedUrl: (path: string) => {
      state.tokenizedUrls.push(path);
      return `tok:${path}`;
    },
    openSseStream: (opts: RecordedSse) => {
      state.sseOptions.push(opts);
      return fakeStream;
    },
    openBinaryStream: async () => ({}) as unknown as Response,
    setAccessToken: (token: string | null, expiresAt?: number | null) => {
      state.tokenSets.push({ token, expiresAt });
    },
    sessionId: () => state.sessionId,
    refreshSession: async (opts?: { silent?: boolean }) => {
      void opts;
      return state.refreshResult;
    },
    notifyLoggedOut: () => {
      state.notifyCount += 1;
    },
  };
  return { transport: api as unknown as HttpTransport, state };
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const checkCall = (
  state: FakeTransportState,
  index: number,
  expected: {
    kind?: 'call' | 'callWithHeaders' | 'upload';
    method?: string;
    path: string;
    body?: unknown;
    asText?: boolean | undefined;
    decode?: ((value: unknown) => unknown) | undefined;
    mediaType?: string;
    file?: unknown;
  },
): boolean => {
  const call = state.calls[index];
  if (call === undefined) return false;
  return (
    (expected.kind === undefined || call.kind === expected.kind) &&
    (expected.method === undefined || call.method === expected.method) &&
    call.path === expected.path &&
    (expected.kind === 'upload' || sameJson(call.body, expected.body)) &&
    (expected.kind === 'upload' || call.asText === expected.asText) &&
    objectIdentity(call.decode, expected.decode) &&
    (expected.kind !== 'upload' || (call.mediaType === expected.mediaType && call.file === expected.file))
  );
};

const objectIdentity = (a: unknown, b: unknown): boolean => a === b;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'adapters_api') {
    const { transport, state } = createFakeTransport();
    const api = createAdapterApi(transport);
    await api.adapters();
    await api.adapter('a/b');
    await api.adapterModels('a1', { refresh: true });
    await api.adapterModels('a1');
    await api.adapterQuota('a1');
    await api.adapterNative('a1', { cwd: '/w' });
    await api.adapterCommands('a1', { cwd: '/w' });
    await api.adapterMcpServers('a1', { cwd: '/w' });
    await api.adapterLogin('a1');
    await api.managedAdapters();
    await api.previewAdapter({ source: '/p' });
    await api.installAdapter({ source: '/p' });
    await api.enableAdapter('a1');
    await api.disableAdapter('a1', { force: true });
    await api.reloadAdapter('a1');
    await api.probeAdapter('a1');
    await api.updateAdapterSettings('a1', { x: 1 });
    await api.uninstallAdapter('a1');
    await api.adapterIntegrations({ cwd: '/w' });
    await api.installAdapterIntegrations({ adapterId: 'a1', integrationId: 'i1' });
    return (
      checkCall(state, 0, { method: 'GET', path: '/api/adapters', decode: adaptersListDecoder }) &&
      checkCall(state, 1, { method: 'GET', path: '/api/adapters/a%2Fb', decode: adapterDecoder }) &&
      checkCall(state, 2, {
        method: 'GET',
        path: '/api/adapters/a1/models?refresh=true',
        decode: adapterModelsDecoder,
      }) &&
      checkCall(state, 3, { method: 'GET', path: '/api/adapters/a1/models', decode: adapterModelsDecoder }) &&
      checkCall(state, 4, { method: 'GET', path: '/api/adapters/a1/quota', decode: adapterQuotaDecoder }) &&
      checkCall(state, 5, {
        method: 'GET',
        path: '/api/adapters/a1/native?cwd=%2Fw',
        decode: adapterNativeDecoder,
      }) &&
      checkCall(state, 6, {
        method: 'GET',
        path: '/api/adapters/a1/commands?cwd=%2Fw',
        decode: adapterCommandsDecoder,
      }) &&
      checkCall(state, 7, {
        method: 'GET',
        path: '/api/adapters/a1/mcp?cwd=%2Fw',
        decode: adapterMcpServersDecoder,
      }) &&
      checkCall(state, 8, { method: 'POST', path: '/api/adapters/a1/login', decode: loginResultDecoder }) &&
      checkCall(state, 9, { method: 'GET', path: '/api/adapters/catalog', decode: adapterCatalogDecoder }) &&
      checkCall(state, 10, {
        method: 'POST',
        path: '/api/adapters/install',
        body: { source: '/p', preview: true },
        decode: adapterInstallPreviewDecoder,
      }) &&
      checkCall(state, 11, {
        method: 'POST',
        path: '/api/adapters/install',
        body: { source: '/p' },
        decode: adapterInstallResponseDecoder,
      }) &&
      checkCall(state, 12, {
        method: 'POST',
        path: '/api/adapters/a1/enable',
        decode: adapterToggleDecoder,
      }) &&
      checkCall(state, 13, {
        method: 'POST',
        path: '/api/adapters/a1/disable?force=true',
        decode: adapterToggleDecoder,
      }) &&
      checkCall(state, 14, {
        method: 'POST',
        path: '/api/adapters/a1/reload',
        decode: adapterToggleDecoder,
      }) &&
      checkCall(state, 15, {
        method: 'POST',
        path: '/api/adapters/a1/probe',
        decode: adapterToggleDecoder,
      }) &&
      checkCall(state, 16, {
        method: 'PATCH',
        path: '/api/adapters/a1/settings',
        body: { settings: { x: 1 } },
        decode: adapterToggleDecoder,
      }) &&
      checkCall(state, 17, { method: 'DELETE', path: '/api/adapters/a1', decode: removedDecoder }) &&
      checkCall(state, 18, {
        method: 'GET',
        path: '/api/adapters/integrations?cwd=%2Fw',
        decode: adapterIntegrationsDecoder,
      }) &&
      checkCall(state, 19, {
        method: 'POST',
        path: '/api/adapters/integrations/install',
        body: { adapterId: 'a1', integrationId: 'i1' },
        decode: adapterIntegrationInstallDecoder,
      })
    );
  }
  if (id === 'attachments_api') {
    const { transport, state } = createFakeTransport();
    const api = createAttachmentsApi(transport);
    const file1 = { name: 'shot.png', type: 'application/octet-stream', size: 3 } as unknown as Blob;
    const file2 = { name: 'hidden.md', type: 'text/plain; charset=utf-8' } as unknown as Blob;
    const file3 = { type: 'application/octet-stream' } as unknown as Blob;
    await api.uploadAttachment(file1, { sessionId: 's1' });
    await api.uploadAttachment(file2, { name: 'notes.md', mediaType: 'image/png; charset=x' });
    await api.uploadAttachment(file3, { name: 'shot.png' });
    await api.deleteAttachment('a/b');
    const url = api.attachmentUrl('/api/attachments/a1');
    return (
      checkCall(state, 0, {
        kind: 'upload',
        path: '/api/attachments?name=shot.png&sessionId=s1',
        mediaType: 'image/png',
        file: file1,
        decode: uploadedAttachmentDecoder,
      }) &&
      checkCall(state, 1, {
        kind: 'upload',
        path: '/api/attachments?name=notes.md',
        mediaType: 'image/png; charset=x',
        file: file2,
        decode: uploadedAttachmentDecoder,
      }) &&
      checkCall(state, 2, {
        kind: 'upload',
        path: '/api/attachments?name=shot.png',
        mediaType: 'image/png',
        file: file3,
        decode: uploadedAttachmentDecoder,
      }) &&
      checkCall(state, 3, {
        method: 'DELETE',
        path: '/api/attachments/a%2Fb',
        decode: decodeVoid,
      }) &&
      url === 'tok:/api/attachments/a1' &&
      state.tokenizedUrls[0] === '/api/attachments/a1'
    );
  }
  if (id === 'attention_auth_api') {
    const { transport, state } = createFakeTransport();
    const attention = createAttentionApi(transport);
    const auth = createAuthApi(transport);
    await attention.attention();
    await attention.attention({ sessionId: 's1', kind: 'permission', pending: true });
    await attention.answerAttention('r/1', { optionId: 'allow' });
    await auth.authStatus();
    state.nextResult = { accessToken: 'issued', expiresAt: 42, expiresInSeconds: 60 };
    const issued = await auth.login('pw');
    state.refreshResult = true;
    const refreshed = await auth.refreshSession({ silent: true });
    state.sessionId = 'sess-1';
    const sid = auth.sessionId?.();
    const logoutOk = await auth.logout();
    const notifyAfterOk = state.notifyCount;
    const failing = createFakeTransport({ failCalls: true });
    const failingAuth = createAuthApi(failing.transport);
    let threw = false;
    try {
      await failingAuth.logout();
    } catch (error) {
      threw = error instanceof Error && error.message === 'logout failed';
    }
    return (
      checkCall(state, 0, {
        method: 'GET',
        path: '/api/attention',
        decode: attentionListDecoder,
      }) &&
      checkCall(state, 1, {
        method: 'GET',
        path: '/api/attention?sessionId=s1&kind=permission&pending=true',
        decode: attentionListDecoder,
      }) &&
      checkCall(state, 2, {
        method: 'POST',
        path: '/api/attention/r%2F1/answer',
        body: { optionId: 'allow' },
        decode: attentionAnswerDecoder,
      }) &&
      checkCall(state, 3, {
        method: 'GET',
        path: '/api/auth/status',
        decode: authStatusDecoder,
      }) &&
      issued.accessToken === 'issued' &&
      issued.expiresAt === 42 &&
      refreshed &&
      sid === 'sess-1' &&
      logoutOk === undefined &&
      notifyAfterOk === 1 &&
      threw &&
      failing.state.notifyCount === 1 &&
      failing.state.calls.length === 1 &&
      failing.state.calls[0]?.path === '/api/auth/logout' &&
      checkCall(state, 4, {
        method: 'POST',
        path: '/api/auth/login',
        body: { password: 'pw', tokenDelivery: 'cookie' },
        decode: authTokenResponseDecoder,
      }) &&
      state.tokenSets.length === 1 &&
      state.tokenSets[0]?.token === 'issued' &&
      state.tokenSets[0]?.expiresAt === 42
    );
  }
  if (id === 'coordination_api') {
    const { transport, state } = createFakeTransport();
    const api = createCoordinationApi(transport);
    await api.coordinationCatalog({ cwd: '/w', onlyReady: true, capability: 'chat', maxCostTier: 'free' });
    await api.coordinationCatalogGet('a/b', { cwd: '/w' });
    await api.coordinationCatalogRecommend({ capabilities: ['chat'], cwd: '/w' });
    await api.discoverCoordinationCatalog();
    await api.upsertCoordinationCatalog('a/b', { adapterId: 'a1', model: null, goodFor: 'x' });
    await api.removeCoordinationCatalog('a/b', { scope: 'user', cwd: '/w' });
    await api.coordinationRuns({ cwd: '/w', kind: 'k', state: 'active', limit: 5 });
    await api.createCoordinationRun({ cwd: '/w', title: 'T' });
    await api.getCoordinationRun('r/1');
    await api.updateCoordinationRun('r/1', { title: 'U' });
    await api.closeCoordinationRun('r/1', { state: 'completed', reason: 'done' });
    await api.coordinationStateList('r/1', { prefix: 'p', limit: 3 });
    await api.coordinationStateGet('r/1', 'k/1');
    await api.coordinationStatePut('r/1', 'k/1', { value: { a: 1 }, expectedVersion: 2 });
    await api.coordinationStateDelete('r/1', 'k/1', { expectedVersion: 2, updatedBy: 'u' });
    await api.coordinationParticipants({ rootId: 'r1', parentId: null, role: 'worker', state: 'idle' });
    await api.coordinationParticipant('p/1');
    await api.coordinationParticipantDiff('p/1', { stat: true });
    await api.coordinationRun('s/1');
    await api.cancelCoordinationParticipant('p/1', { cascade: true });
    await api.integrateCoordinationParticipant('p/1', { strategy: 'patch' });
    await api.coordinationMessages({ to: 'b', rootId: 'r1', status: 'pending', limit: 2 });
    await api.coordinationJournal({ afterSeq: 1, beforeSeq: 5, rootId: 'r1', types: 'x', limit: 2 });
    await api.appendCoordinationRecipeEvent('r/1', { type: 'recipe.done', data: { ok: true } });
    await api.replyCoordinationMessage('m/1', { answer: 'yes' });
    await api.sendCoordinationMessage({ to: 'b', body: 'hi' });
    return (
      checkCall(state, 0, {
        method: 'GET',
        path: '/api/coordination/catalog?cwd=%2Fw&onlyReady=true&capability=chat&maxCostTier=free',
        decode: coordinationCatalogDecoder,
      }) &&
      checkCall(state, 1, {
        method: 'GET',
        path: '/api/coordination/catalog/a%2Fb?cwd=%2Fw',
        decode: coordinationCatalogGetDecoder,
      }) &&
      checkCall(state, 2, {
        method: 'POST',
        path: '/api/coordination/catalog/recommend',
        body: { capabilities: ['chat'], cwd: '/w' },
        decode: coordinationRecommendDecoder,
      }) &&
      checkCall(state, 3, {
        method: 'GET',
        path: '/api/coordination/catalog?discover=1',
        decode: coordinationDiscoverDecoder,
      }) &&
      checkCall(state, 4, {
        method: 'PUT',
        path: '/api/coordination/catalog/a%2Fb',
        body: { adapterId: 'a1', model: null, goodFor: 'x' },
        decode: coordinationEntryDecoder,
      }) &&
      checkCall(state, 5, {
        method: 'DELETE',
        path: '/api/coordination/catalog/a%2Fb?scope=user&cwd=%2Fw',
        decode: coordinationRemovedDecoder,
      }) &&
      checkCall(state, 6, {
        method: 'GET',
        path: '/api/coordination/runs?cwd=%2Fw&kind=k&state=active&limit=5',
        decode: coordinationRunsDecoder,
      }) &&
      checkCall(state, 7, {
        method: 'POST',
        path: '/api/coordination/runs',
        body: { cwd: '/w', title: 'T' },
        decode: coordinationRunDecoder,
      }) &&
      checkCall(state, 8, {
        method: 'GET',
        path: '/api/coordination/runs/r%2F1',
        decode: coordinationSnapshotDecoder,
      }) &&
      checkCall(state, 9, {
        method: 'PATCH',
        path: '/api/coordination/runs/r%2F1',
        body: { title: 'U' },
        decode: coordinationRunDecoder,
      }) &&
      checkCall(state, 10, {
        method: 'POST',
        path: '/api/coordination/runs/r%2F1/close',
        body: { state: 'completed', reason: 'done' },
        decode: coordinationRunDecoder,
      }) &&
      checkCall(state, 11, {
        method: 'GET',
        path: '/api/coordination/runs/r%2F1/state?prefix=p&limit=3',
        decode: coordinationStateListDecoder,
      }) &&
      checkCall(state, 12, {
        method: 'GET',
        path: '/api/coordination/runs/r%2F1/state/k%2F1',
        decode: coordinationStateGetDecoder,
      }) &&
      checkCall(state, 13, {
        method: 'PUT',
        path: '/api/coordination/runs/r%2F1/state/k%2F1',
        body: { value: { a: 1 }, expectedVersion: 2 },
        decode: coordinationStatePutDecoder,
      }) &&
      checkCall(state, 14, {
        method: 'DELETE',
        path: '/api/coordination/runs/r%2F1/state/k%2F1?expectedVersion=2&updatedBy=u',
        decode: coordinationDeletedDecoder,
      }) &&
      checkCall(state, 15, {
        method: 'GET',
        path: '/api/coordination/participants?rootId=r1&parentId=null&role=worker&state=idle',
        decode: coordinationParticipantsDecoder,
      }) &&
      checkCall(state, 16, {
        method: 'GET',
        path: '/api/coordination/participants/p%2F1',
        decode: coordinationParticipantDetailDecoder,
      }) &&
      checkCall(state, 17, {
        method: 'GET',
        path: '/api/coordination/participants/p%2F1/diff?stat=true',
        decode: coordinationWorkspaceDiffDecoder,
      }) &&
      checkCall(state, 18, {
        method: 'GET',
        path: '/api/coordination/sessions/s%2F1/run',
        decode: coordinationSnapshotDecoder,
      }) &&
      checkCall(state, 19, {
        method: 'POST',
        path: '/api/coordination/participants/p%2F1/cancel',
        body: { cascade: true },
        decode: coordinationParticipantCancelDecoder,
      }) &&
      checkCall(state, 20, {
        method: 'POST',
        path: '/api/coordination/participants/p%2F1/integrate',
        body: { strategy: 'patch' },
        decode: coordinationIntegrateDecoder,
      }) &&
      checkCall(state, 21, {
        method: 'GET',
        path: '/api/coordination/messages?to=b&rootId=r1&status=pending&limit=2',
        decode: coordinationMessagesDecoder,
      }) &&
      checkCall(state, 22, {
        method: 'GET',
        path: '/api/coordination/journal?afterSeq=1&beforeSeq=5&rootId=r1&types=x&limit=2',
        decode: coordinationJournalDecoder,
      }) &&
      checkCall(state, 23, {
        method: 'POST',
        path: '/api/coordination/runs/r%2F1/events',
        body: { type: 'recipe.done', data: { ok: true } },
        decode: coordinationJournalEventDecoder,
      }) &&
      checkCall(state, 24, {
        method: 'POST',
        path: '/api/coordination/messages/m%2F1/reply',
        body: { answer: 'yes' },
        decode: coordinationMessageDecoder,
      }) &&
      checkCall(state, 25, {
        method: 'POST',
        path: '/api/coordination/send',
        body: { to: 'b', body: 'hi' },
        decode: coordinationMessageDecoder,
      })
    );
  }
  if (id === 'events_logs_api') {
    const { transport, state } = createFakeTransport();
    const events = createEventsApi(transport);
    const logs = createLogsApi(transport);
    const stream = events.events({ sessionId: 's1', backfill: false });
    const eventSse = state.sseOptions[0];
    await logs.logs({ afterId: 10, level: 'warn', source: 'core', limit: 5 });
    const logStream = logs.logStream({ afterId: 10, level: 'warn', source: 'core', limit: 5 });
    const logSse = state.sseOptions[1];
    const pluginItem = {
      stream: 'plugin',
      seq: 99,
      at: 1,
      sessionId: null,
      pluginId: 'p',
      event: { type: 'x' },
    };
    const paneItem = {
      stream: 'pane',
      seq: 9,
      at: 1,
      sessionId: null,
      paneId: 'p',
      event: { type: 'pane.deleted' },
    };
    const agentItem = {
      stream: 'agent',
      seq: 5,
      at: 1,
      sessionId: 's1',
      adapterId: 'a',
      parentSessionId: null,
      event: { type: 'x' },
    };
    return (
      checkCall(state, 0, {
        method: 'GET',
        path: '/api/logs?afterId=10&level=warn&source=core&limit=5',
        decode: logsResponseDecoder,
      }) &&
      eventSse !== undefined &&
      eventSse.decode === streamItemDecoder &&
      eventSse.buildUrl(0) === '/api/events?sessionId=s1&backfill=0' &&
      eventSse.buildUrl(5) === '/api/events?sessionId=s1&since=5' &&
      eventSse.buildUrl(0) === '/api/events?sessionId=s1' &&
      eventSse.cursorOf(pluginItem) === 0 &&
      eventSse.cursorOf(paneItem) === 0 &&
      eventSse.cursorOf(agentItem) === 5 &&
      logSse !== undefined &&
      logSse.decode === logEntryDecoder &&
      logSse.buildUrl(0) === '/api/logs/stream?afterId=10&level=warn&source=core&limit=5' &&
      logSse.buildUrl(12) === '/api/logs/stream?afterId=12&level=warn&source=core' &&
      logSse.buildUrl(0) === '/api/logs/stream?afterId=10&level=warn&source=core' &&
      logSse.cursorOf({ id: 7 }) === 7 &&
      stream.lastSeq === 0 &&
      logStream.lastSeq === 0
    );
  }
  if (id === 'files_git_api') {
    const { transport, state } = createFakeTransport();
    const files = createFilesApi(transport);
    const git = createGitApi(transport);
    await files.sessionFilesList('s/1', { path: 'a/b.ts', hidden: true });
    await files.sessionFilesList('s1');
    await files.sessionFileRead('s1', 'a/b.ts');
    await files.sessionFilesSearch('s1', 'q x');
    const download = files.sessionFileDownloadUrl('s/1', 'a/b.ts', true);
    await git.gitContext('s/1');
    await git.gitHistory('s/1');
    await git.gitStatus('s/1', { mode: 'uncommitted', commit: 'abc' });
    await git.gitPatch('s/1', { mode: 'commit', commit: 'abc', paths: ['a b', 'c'] });
    await git.gitBlob('s/1', { mode: 'uncommitted', side: 'old', path: 'a/b.ts' });
    return (
      checkCall(state, 0, {
        method: 'GET',
        path: '/api/sessions/s%2F1/files?path=a%2Fb.ts&hidden=1',
        decode: filesListDecoder,
      }) &&
      checkCall(state, 1, {
        method: 'GET',
        path: '/api/sessions/s1/files?path=',
        decode: filesListDecoder,
      }) &&
      checkCall(state, 2, {
        method: 'GET',
        path: '/api/sessions/s1/files/read?path=a%2Fb.ts',
        decode: filesTextDecoder,
      }) &&
      checkCall(state, 3, {
        method: 'GET',
        path: '/api/sessions/s1/files/search?q=q+x',
        decode: filesSearchDecoder,
      }) &&
      download === 'tok:/api/sessions/s%2F1/files/download?path=a%2Fb.ts&download=1' &&
      checkCall(state, 4, {
        method: 'GET',
        path: '/api/sessions/s%2F1/git/context',
        decode: gitContextDecoder,
      }) &&
      checkCall(state, 5, {
        method: 'GET',
        path: '/api/sessions/s%2F1/git/history',
        decode: gitHistoryDecoder,
      }) &&
      checkCall(state, 6, {
        method: 'GET',
        path: '/api/sessions/s%2F1/git/status?mode=uncommitted&commit=abc',
        decode: gitStatusDecoder,
      }) &&
      checkCall(state, 7, {
        method: 'GET',
        path: '/api/sessions/s%2F1/git/patch?mode=commit&commit=abc&path=a+b&path=c',
        decode: gitPatchDecoder,
      }) &&
      checkCall(state, 8, {
        method: 'GET',
        path: '/api/sessions/s%2F1/git/blob?mode=uncommitted&side=old&path=a%2Fb.ts',
        decode: gitBlobDecoder,
      })
    );
  }
  if (id === 'panes_policy_workspaces_api') {
    const { transport, state } = createFakeTransport();
    const panes = createPaneApi(transport);
    const policy = createPolicyApi(transport);
    const workspaces = createWorkspaceApi(transport);
    await panes.panes();
    await panes.pane('p/1');
    await panes.createPane({ name: 'P' } as never);
    await panes.updatePane('p/1', { name: 'Q' } as never);
    await panes.deletePane('p/1');
    await policy.policyExplain({ path: '/x' } as never);
    await policy.addPolicy([{ action: 'allow_once' }]);
    await policy.loadPolicy({ rules: [] } as never);
    await workspaces.workspaces();
    await workspaces.workspace('w/1');
    await workspaces.createWorkspace({ name: 'W' } as never);
    await workspaces.updateWorkspace('w/1', { name: 'U' } as never);
    await workspaces.deleteWorkspace('w/1');
    await workspaces.createWorktree('w/1', { name: 'wt' } as never);
    await workspaces.deleteWorktree('w/1', { name: 'wt' } as never);
    return (
      checkCall(state, 0, { method: 'GET', path: '/api/panes', decode: panesDecoder }) &&
      checkCall(state, 1, { method: 'GET', path: '/api/panes/p%2F1', decode: paneDecoder }) &&
      checkCall(state, 2, {
        method: 'POST',
        path: '/api/panes',
        body: { name: 'P' },
        decode: paneDecoder,
      }) &&
      checkCall(state, 3, {
        method: 'PATCH',
        path: '/api/panes/p%2F1',
        body: { name: 'Q' },
        decode: paneDecoder,
      }) &&
      checkCall(state, 4, { method: 'DELETE', path: '/api/panes/p%2F1', decode: decodeVoid }) &&
      checkCall(state, 5, {
        method: 'POST',
        path: '/api/policy/explain',
        body: { path: '/x' },
        decode: policyDecisionDecoder,
      }) &&
      checkCall(state, 6, {
        method: 'POST',
        path: '/api/policy',
        body: [{ action: 'allow_once' }],
        decode: decodeVoid,
      }) &&
      checkCall(state, 7, {
        method: 'POST',
        path: '/api/policy/load',
        body: { rules: [] },
        decode: decodeVoid,
      }) &&
      checkCall(state, 8, {
        method: 'GET',
        path: '/api/workspaces',
        decode: workspacesDecoder,
      }) &&
      checkCall(state, 9, {
        method: 'GET',
        path: '/api/workspaces/w%2F1',
        decode: workspaceDecoder,
      }) &&
      checkCall(state, 10, {
        method: 'POST',
        path: '/api/workspaces',
        body: { name: 'W' },
        decode: workspaceDecoder,
      }) &&
      checkCall(state, 11, {
        method: 'PATCH',
        path: '/api/workspaces/w%2F1',
        body: { name: 'U' },
        decode: workspaceDecoder,
      }) &&
      checkCall(state, 12, {
        method: 'DELETE',
        path: '/api/workspaces/w%2F1',
        decode: decodeVoid,
      }) &&
      checkCall(state, 13, {
        method: 'POST',
        path: '/api/workspaces/w%2F1/worktrees',
        body: { name: 'wt' },
        decode: worktreeCreateDecoder,
      }) &&
      checkCall(state, 14, {
        method: 'DELETE',
        path: '/api/workspaces/w%2F1/worktrees',
        body: { name: 'wt' },
        decode: workspaceDecoder,
      })
    );
  }
  if (id === 'plugins_api') {
    const { transport, state } = createFakeTransport();
    const api = createPluginsApi(transport);
    await api.list({ status: 'active' });
    await api.pluginBootstrap({ safeMode: true });
    await api.pluginBootstrap();
    await api.enable('p/1');
    await api.disable('p/1');
    await api.reorder(['p1', 'p2']);
    await api.saveSettings('p/1', { x: 1 });
    await api.previewInstall({ path: '/p' });
    await api.install({ path: '/p' });
    await api.uninstall('p/1');
    await api.kvGet?.('p/1', { scope: 'workspace:w1', key: 'k' });
    await api.kvSet?.('p/1', { scope: 'global', key: 'k', value: 2 });
    await api.kvDelete?.('p/1', { scope: 'global', key: 'k' });
    return (
      checkCall(state, 0, {
        method: 'GET',
        path: '/api/plugins?status=active',
        decode: pluginListDecoder,
      }) &&
      checkCall(state, 1, {
        method: 'GET',
        path: '/api/plugins/bootstrap?safeMode=1',
        decode: pluginBootstrapDecoder,
      }) &&
      checkCall(state, 2, {
        method: 'GET',
        path: '/api/plugins/bootstrap',
        decode: pluginBootstrapDecoder,
      }) &&
      checkCall(state, 3, {
        method: 'POST',
        path: '/api/plugins/p%2F1/enable',
        decode: pluginToggleDecoder,
      }) &&
      checkCall(state, 4, {
        method: 'POST',
        path: '/api/plugins/p%2F1/disable',
        decode: pluginToggleDecoder,
      }) &&
      checkCall(state, 5, {
        method: 'POST',
        path: '/api/plugins/reorder',
        body: { order: ['p1', 'p2'] },
        decode: pluginReorderDecoder,
      }) &&
      checkCall(state, 6, {
        method: 'PATCH',
        path: '/api/plugins/p%2F1/settings',
        body: { settings: { x: 1 } },
        decode: pluginSettingsDecoder,
      }) &&
      checkCall(state, 7, {
        method: 'POST',
        path: '/api/plugins/install',
        body: { path: '/p', preview: true },
        decode: pluginInstallPreviewDecoder,
      }) &&
      checkCall(state, 8, {
        method: 'POST',
        path: '/api/plugins/install',
        body: { path: '/p', preview: false },
        decode: pluginInstallDecoder,
      }) &&
      checkCall(state, 9, { method: 'DELETE', path: '/api/plugins/p%2F1', decode: decodeVoid }) &&
      checkCall(state, 10, {
        method: 'GET',
        path: '/api/plugins/p%2F1/kv?scope=workspace%3Aw1&key=k',
        decode: pluginKvGetDecoder,
      }) &&
      checkCall(state, 11, {
        method: 'PUT',
        path: '/api/plugins/p%2F1/kv',
        body: { scope: 'global', key: 'k', value: 2 },
        decode: pluginKvPutDecoder,
      }) &&
      checkCall(state, 12, {
        method: 'DELETE',
        path: '/api/plugins/p%2F1/kv?scope=global&key=k',
        decode: pluginKvDeleteDecoder,
      })
    );
  }
  if (id === 'sessions_api_a') {
    const { transport, state } = createFakeTransport();
    const api = createSessionApi(transport);
    await api.sessions({
      adapterId: 'a1',
      workspaceId: 'w1',
      state: ['idle', 'working'],
      needingAttention: true,
      archived: false,
    });
    await api.sessions({ state: 'idle' });
    await api.session('s/1');
    await api.createSession({ adapterId: 'a1', cwd: '/w' });
    await api.deleteSession('s/1');
    await api.resumeLatest();
    await api.closeSession('s/1');
    await api.setModel('s/1', { model: 'm1' } as never);
    await api.setMode('s/1', { mode: 'plan' } as never);
    await api.setEffort('s/1', { effort: 'high' } as never);
    await api.setConfig('s/1', { key: 'k' } as never);
    await api.commands('s/1');
    await api.mcpServers('s/1', { refresh: true });
    await api.prepareSession('s/1', { warmup: true });
    await api.fork('s/1');
    await api.compact('s/1');
    await api.rollback('s/1', { seq: 1 } as never);
    await api.rename('s/1', { title: 'T' } as never);
    await api.archive('s/1');
    await api.setWorkspace('s/1', { workspaceId: 'w1' } as never);
    await api.shell('s/1', { command: 'ls' } as never);
    return (
      checkCall(state, 0, {
        method: 'GET',
        path: '/api/sessions?adapterId=a1&workspaceId=w1&state=idle%2Cworking&needingAttention=true&archived=false',
        decode: sessionsListDecoder,
      }) &&
      checkCall(state, 1, {
        method: 'GET',
        path: '/api/sessions?state=idle',
        decode: sessionsListDecoder,
      }) &&
      checkCall(state, 2, { method: 'GET', path: '/api/sessions/s%2F1', decode: sessionDecoder }) &&
      checkCall(state, 3, {
        method: 'POST',
        path: '/api/sessions',
        body: { adapterId: 'a1', cwd: '/w' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 4, { method: 'DELETE', path: '/api/sessions/s%2F1', decode: decodeVoid }) &&
      checkCall(state, 5, {
        method: 'POST',
        path: '/api/sessions/resume-latest',
        body: {},
        decode: sessionDecoder,
      }) &&
      checkCall(state, 6, { method: 'POST', path: '/api/sessions/s%2F1/close', decode: decodeVoid }) &&
      checkCall(state, 7, {
        method: 'POST',
        path: '/api/sessions/s%2F1/model',
        body: { model: 'm1' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 8, {
        method: 'POST',
        path: '/api/sessions/s%2F1/mode',
        body: { mode: 'plan' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 9, {
        method: 'POST',
        path: '/api/sessions/s%2F1/effort',
        body: { effort: 'high' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 10, {
        method: 'POST',
        path: '/api/sessions/s%2F1/config',
        body: { key: 'k' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 11, {
        method: 'GET',
        path: '/api/sessions/s%2F1/commands',
        decode: commandsDecoder,
      }) &&
      checkCall(state, 12, {
        method: 'GET',
        path: '/api/sessions/s%2F1/mcp?refresh=1',
        decode: mcpStatusDecoder,
      }) &&
      checkCall(state, 13, {
        method: 'POST',
        path: '/api/sessions/s%2F1/prepare?warmup=1',
        decode: sessionDecoder,
      }) &&
      checkCall(state, 14, {
        method: 'POST',
        path: '/api/sessions/s%2F1/fork',
        body: {},
        decode: sessionDecoder,
      }) &&
      checkCall(state, 15, {
        method: 'POST',
        path: '/api/sessions/s%2F1/compact',
        decode: compactionOutcomeDecoder,
      }) &&
      checkCall(state, 16, {
        method: 'POST',
        path: '/api/sessions/s%2F1/rollback',
        body: { seq: 1 },
        decode: decodeVoid,
      }) &&
      checkCall(state, 17, {
        method: 'POST',
        path: '/api/sessions/s%2F1/rename',
        body: { title: 'T' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 18, {
        method: 'POST',
        path: '/api/sessions/s%2F1/archive',
        body: {},
        decode: sessionDecoder,
      }) &&
      checkCall(state, 19, {
        method: 'POST',
        path: '/api/sessions/s%2F1/workspace',
        body: { workspaceId: 'w1' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 20, {
        method: 'POST',
        path: '/api/sessions/s%2F1/shell',
        body: { command: 'ls' },
        decode: decodeVoid,
      })
    );
  }
  if (id === 'sessions_api_b') {
    const { transport, state } = createFakeTransport();
    const api = createSessionApi(transport);
    await api.stopTask('s/1', 't/2');
    await api.seen('s/1');
    await api.interrupt('s/1');
    await api.steer('s/1', { text: 'go' } as never);
    await api.resume('s/1');
    await api.prompt('s/1', { text: 'hi' } as never);
    await api.view('s/1', { view: 'brief', grep: 'x', maxTokens: 10 });
    await api.recallPreview('s/1', { query: 'q' } as never);
    await api.recallConfig();
    await api.updateRecallConfig({} as never);
    await api.rebuildRecallIndex();
    await api.resolvePointer('s/1', 1, 2);
    await api.resolvePointer('s/1', 1, 2, 9);
    await api.messages('s/1', { limit: 5, afterSeq: 2, roles: ['user', 'assistant'] });
    await api.messages('s/1');
    state.headers = new Map([
      ['x-dirijen-seq', '12'],
      ['x-dirijen-truncated', '1'],
    ]);
    state.nextResult = [];
    const snapshot = await api.messagesSnapshot('s/1', { limit: 3 });
    state.headers = new Map();
    const snapshot2 = await api.messagesSnapshot('s/1');
    await api.nativeHistory('s/1', { cursor: 'c1', limit: 4 });
    await api.resumeNative({ adapterId: 'a1', nativeId: 'n1', cwd: '/w', workspaceId: 'w1' });
    const exported = await api.exportSession('s/1');
    await api.exportSession('s/1', 'markdown');
    await api.getDraft('s/1');
    await api.saveDraft('s/1', { text: 'd' } as never);
    await api.deleteDraft('s/1');
    await api.promptHistory({ sessionId: 's1', workspaceId: 'w1', q: 'hi', limit: 2 });
    return (
      checkCall(state, 0, {
        method: 'POST',
        path: '/api/sessions/s%2F1/tasks/t%2F2/stop',
        decode: decodeVoid,
      }) &&
      checkCall(state, 1, { method: 'POST', path: '/api/sessions/s%2F1/seen', decode: sessionDecoder }) &&
      checkCall(state, 2, { method: 'POST', path: '/api/sessions/s%2F1/interrupt', decode: decodeVoid }) &&
      checkCall(state, 3, {
        method: 'POST',
        path: '/api/sessions/s%2F1/steer',
        body: { text: 'go' },
        decode: decodeVoid,
      }) &&
      checkCall(state, 4, { method: 'POST', path: '/api/sessions/s%2F1/resume', decode: sessionDecoder }) &&
      checkCall(state, 5, {
        method: 'POST',
        path: '/api/sessions/s%2F1/prompt',
        body: { text: 'hi' },
        decode: promptAcceptedDecoder,
      }) &&
      checkCall(state, 6, {
        method: 'GET',
        path: '/api/sessions/s%2F1/view?view=brief&grep=x&maxTokens=10',
        decode: viewDecoder,
      }) &&
      checkCall(state, 7, {
        method: 'POST',
        path: '/api/sessions/s%2F1/recall/preview',
        body: { query: 'q' },
        decode: recallPreviewDecoder,
      }) &&
      checkCall(state, 8, { method: 'GET', path: '/api/recall/config', decode: recallConfigDecoder }) &&
      checkCall(state, 9, {
        method: 'PUT',
        path: '/api/recall/config',
        body: {},
        decode: recallConfigDecoder,
      }) &&
      checkCall(state, 10, {
        method: 'POST',
        path: '/api/recall/rebuild',
        body: {},
        decode: recallStatsDecoder,
      }) &&
      checkCall(state, 11, {
        method: 'POST',
        path: '/api/sessions/s%2F1/pointer',
        body: { startLine: 1, endLine: 2 },
        decode: pointerResolutionDecoder,
      }) &&
      checkCall(state, 12, {
        method: 'POST',
        path: '/api/sessions/s%2F1/pointer',
        body: { startLine: 1, endLine: 2, projectionHeadSeq: 9 },
        decode: pointerResolutionDecoder,
      }) &&
      checkCall(state, 13, {
        method: 'GET',
        path: '/api/sessions/s%2F1/messages?limit=5&afterSeq=2&roles=user%2Cassistant',
        decode: messagesDecoder,
      }) &&
      checkCall(state, 14, {
        method: 'GET',
        path: '/api/sessions/s%2F1/messages',
        decode: messagesDecoder,
      }) &&
      snapshot.seq === 12 &&
      snapshot.truncated === true &&
      snapshot2.seq === 0 &&
      snapshot2.truncated === undefined &&
      checkCall(state, 15, {
        kind: 'callWithHeaders',
        method: 'GET',
        path: '/api/sessions/s%2F1/messages?limit=3',
        decode: messagesDecoder,
      }) &&
      checkCall(state, 16, {
        kind: 'callWithHeaders',
        method: 'GET',
        path: '/api/sessions/s%2F1/messages',
        decode: messagesDecoder,
      }) &&
      checkCall(state, 17, {
        method: 'GET',
        path: '/api/sessions/s%2F1/history?cursor=c1&limit=4',
        decode: nativeHistoryDecoder,
      }) &&
      checkCall(state, 18, {
        method: 'POST',
        path: '/api/sessions/resume-native',
        body: { adapterId: 'a1', nativeId: 'n1', cwd: '/w', workspaceId: 'w1' },
        decode: sessionDecoder,
      }) &&
      checkCall(state, 19, {
        method: 'GET',
        path: '/api/sessions/s%2F1/export?format=json',
        asText: true,
        decode: decodeText,
      }) &&
      checkCall(state, 20, {
        method: 'GET',
        path: '/api/sessions/s%2F1/export?format=markdown',
        asText: true,
        decode: decodeText,
      }) &&
      checkCall(state, 21, {
        method: 'GET',
        path: '/api/sessions/s%2F1/draft',
        decode: sessionDraftDecoder,
      }) &&
      checkCall(state, 22, {
        method: 'PUT',
        path: '/api/sessions/s%2F1/draft',
        body: { text: 'd' },
        decode: sessionDraftDecoder,
      }) &&
      checkCall(state, 23, {
        method: 'DELETE',
        path: '/api/sessions/s%2F1/draft',
        decode: decodeVoid,
      }) &&
      checkCall(state, 24, {
        method: 'GET',
        path: '/api/prompts/history?sessionId=s1&workspaceId=w1&q=hi&limit=2',
        decode: promptHistoryDecoder,
      }) &&
      exported === state.nextResult
    );
  }
  if (id === 'system_api') {
    const { transport, state } = createFakeTransport();
    const api = createSystemApi(transport);
    await api.health();
    await api.info();
    await api.bootstrap();
    await api.fsDirs('/w');
    await api.fsMkdir({ parent: '/w', name: 'new' });
    await api.fsFiles({ cwd: '/w', workspaceId: 'w1', q: 'x', limit: 3, includeDirs: true });
    return (
      checkCall(state, 0, { method: 'GET', path: '/api/health', decode: healthDecoder }) &&
      checkCall(state, 1, { method: 'GET', path: '/api/info', decode: serverInfoDecoder }) &&
      checkCall(state, 2, { method: 'GET', path: '/api/bootstrap', decode: bootstrapDecoder }) &&
      checkCall(state, 3, {
        method: 'GET',
        path: '/api/fs/dirs?path=%2Fw',
        decode: fsDirsDecoder,
      }) &&
      checkCall(state, 4, {
        method: 'POST',
        path: '/api/fs/dirs',
        body: { parent: '/w', name: 'new' },
        decode: fsDirsDecoder,
      }) &&
      checkCall(state, 5, {
        method: 'GET',
        path: '/api/fs/files?cwd=%2Fw&workspaceId=w1&q=x&limit=3&includeDirs=true',
        decode: fsFilesDecoder,
      })
    );
  }
  const requests: Array<{ url: string; method: string | undefined }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, method: init?.method });
    const body = url.endsWith('/api/bootstrap')
      ? {
          info: {
            name: 'd',
            version: '1',
            contractVersion: 4,
            startedAt: 1,
            cwd: '/w',
            turnTimeoutMs: 1,
            adapters: [],
          },
          sessions: [],
          workspaces: [],
          panes: [],
        }
      : url.endsWith('/api/plugins/bootstrap?safeMode=1')
        ? { plugins: [], safeMode: true }
        : url.endsWith('/api/health')
          ? { ok: true, version: '1', startedAt: 1, uptimeMs: 1 }
          : { id: 'x' };
    const text = JSON.stringify(body);
    const response = {
      ok: true,
      status: 200,
      statusText: '',
      headers: { get: () => null },
      text: async () => text,
      json: async () => body,
    };
    return response as unknown as Response;
  }) as unknown as typeof fetch;
  const client = createClient({
    baseUrl: 'http://api.example',
    fetchImpl,
    requestTimeoutMs: 0,
    uploadTimeoutMs: 0,
  });
  const boot = await client.systemBootstrap();
  const pluginBoot = await client.pluginBootstrap({ safeMode: true });
  const legacyBoot = await client.bootstrap();
  const info = await client.call({ method: 'GET', path: '/api/info' });
  const health = await client.health();
  return (
    client.baseUrl === 'http://api.example' &&
    typeof client.call === 'function' &&
    typeof client.openSseStream === 'function' &&
    typeof client.openBinaryStream === 'function' &&
    typeof client.sessions === 'function' &&
    typeof client.login === 'function' &&
    typeof client.kvGet === 'function' &&
    boot.sessions.length === 0 &&
    legacyBoot.sessions.length === 0 &&
    pluginBoot.safeMode === true &&
    (info as { readonly id?: string }).id === 'x' &&
    health.ok === true &&
    requests.map((request) => `${request.method ?? ''}:${request.url}`).join('|') ===
      'GET:http://api.example/api/bootstrap|GET:http://api.example/api/plugins/bootstrap?safeMode=1|GET:http://api.example/api/bootstrap|GET:http://api.example/api/info|GET:http://api.example/api/health'
  );
};

export const checkApiCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const clientApiCasesHold = () => lastCase === 'none' || caseHolds;
