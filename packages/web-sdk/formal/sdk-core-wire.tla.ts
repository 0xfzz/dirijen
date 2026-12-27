/**
 * DIRECT — exercises the client runtime wire layers:
 * `packages/web-sdk/src/client/runtime/wire-decode.ts` (`schemaDecoder`,
 * `decodeUnknown`, `decodeText`, `decodeVoid`, `WireDecodeError`) and
 * `packages/web-sdk/src/client/runtime/wire-error.ts` (`WireError`),
 * `src/client/runtime/errors.ts` (`describeError`), plus the Valibot wire
 * decoders exported by `wire-ui-schemas.ts`, `wire-core-schemas.ts`,
 * `wire-domain-schemas.ts`, and `wire-feature-schemas.ts`. Those modules all
 * consume the shared primitives/vocabulary schemas from `wire-primitives.ts`.
 *
 * State: `lastCase` selects one of 23 schema fixture scenarios; `caseHolds`
 * records the evaluated result (one-time evaluation from the initial state).
 * Bounds: fixed literal response fixtures matching and violating each schema's
 * required fields/enums.
 * Properties: valid wire payloads decode to their expected shapes (including an
 * optional unlearned `availableEfforts` and resumed session launch fields);
 * malformed payloads throw `WireDecodeError`/`WireError` paths or reject
 * missing/invalid required fields; `decodeText`/`decodeVoid` enforce body
 * shapes; `WireError` carries status/code/hint and `isUnauthorized`;
 * `describeError` composes hints only when present.
 * Exclusions: real HTTP/SSE I/O (modeled in `sdk-core-http.tla.ts`), locale or
 * timestamp semantics, valibot issue message wording beyond path/throw.
 */

import * as v from 'valibot';
import { describeError } from '../src/client/runtime/errors.ts';
import {
  attentionAnswerDecoder,
  attentionListDecoder,
  authRefreshDecoder,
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
  objectDecoder,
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
  subworkspaceDecoder,
  unknownArrayDecoder,
  uploadedAttachmentDecoder,
  viewDecoder,
  workspaceDecoder,
} from '../src/client/runtime/wire-core-schemas.ts';
import {
  decodeText,
  decodeUnknown,
  decodeVoid,
  schemaDecoder,
  WireDecodeError,
} from '../src/client/runtime/wire-decode.ts';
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
import { WireError } from '../src/client/runtime/wire-error.ts';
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
  logStreamEntryDecoder,
  serverInfoDecoder,
  streamItemDecoder,
  worktreeCreateDecoder,
} from '../src/client/runtime/wire-feature-schemas.ts';
import {
  authStatusResponseSchema,
  authTokenResponseSchema,
  fsDirsResponseSchema,
  fsFilesResponseSchema,
  paneLayoutNodeSchema,
  paneSchema,
  subworkspaceSchema,
  uploadedAttachmentSchema,
  workspaceSchema,
} from '../src/client/runtime/wire-ui-schemas.ts';

type CaseId =
  | 'decode_errors'
  | 'decode_text_void_unknown'
  | 'wire_error'
  | 'describe_error'
  | 'ui_subworkspace'
  | 'ui_pane_workspace'
  | 'ui_fs_responses'
  | 'ui_attachments_auth'
  | 'core_session'
  | 'core_messages'
  | 'core_prompts_views'
  | 'core_attention_policy'
  | 'core_logs_health'
  | 'core_commands_mcp'
  | 'domain_adapters'
  | 'domain_managed_catalog'
  | 'domain_plugins'
  | 'domain_plugin_kv'
  | 'feature_files'
  | 'feature_git'
  | 'feature_coordination'
  | 'feature_server_stream'
  | 'feature_bootstrap_worktree';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const throwsDecode = (decoder: (value: unknown) => unknown, value: unknown): boolean => {
  try {
    decoder(value);
    return false;
  } catch (error) {
    return error instanceof WireDecodeError;
  }
};

const adapterInfo = () => ({
  id: 'a1',
  name: 'A1',
  tier: 'T1',
  source: 'builtin',
  homepage: 'https://example.com',
  description: '',
  capabilities: { streaming: true, resume: true, mcp: false, images: false },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: {
    structured: true,
    kinds: ['permission'],
    outcomes: ['selected'],
    persistence: 'none',
    policyBinding: false,
    policyIntercept: true,
  },
  probe: null,
  models: { selectable: true, listable: true },
  quota: { reportable: true },
  session: { longLived: false, importable: true, history: true },
  permissions: { modes: [] },
  effort: { levels: [] },
});

const managedAdapter = () => ({
  id: 'a1',
  displayName: 'A1',
  version: '1.0.0',
  contractVersion: 4,
  source: 'builtin',
  sourcePath: '/p',
  enabled: true,
  status: 'active',
  error: null,
  iconUrls: null,
  settings: {},
  settingsSchema: null,
  adapterInfo: adapterInfo(),
  probe: null,
});

const pluginSnapshot = () => ({
  id: 'p1',
  displayName: 'P1',
  version: '1.0.0',
  sourceType: 'builtin',
  sourcePath: '/p',
  layer: 'builtin',
  priority: 0,
  loadOrder: 0,
  enabled: true,
  status: 'active',
  lastError: null,
  capabilities: [],
  requires: [],
  after: [],
  before: [],
  settings: {},
  grantedCaps: [],
});

const pluginPreview = () => ({
  id: 'p1',
  displayName: 'P1',
  version: '1.0.0',
  capabilities: [],
  requires: [],
  settingsSchema: null,
  sourcePath: '/p',
});

const sessionFixture = () => ({
  id: 's1',
  adapterId: 'a1',
  parentSessionId: null,
  cwd: '/w',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 1,
  updatedAt: 1,
  lastSeq: 1,
  pendingAttention: [],
  generation: 1,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
  workspaceId: 'w1',
  seen: true,
});

const workspaceFixture = () => ({ id: 'w1', name: 'W', createdAt: 1 });
const paneFixture = () => ({ id: 'p1', name: 'P', sessionIds: [], createdAt: 1 });

const coordProfile = () => ({
  id: 'cp',
  title: 'CP',
  adapterId: 'a1',
  model: null,
  costTier: 'free',
  capabilities: [],
  goodFor: '',
  ready: true,
  source: 'db',
});

const coordRun = () => ({
  id: 'r1',
  originSessionId: null,
  cwd: '/w',
  state: 'active',
  deadlineAt: null,
  createdAt: 1,
  updatedAt: 1,
});

const coordParticipant = () => ({
  id: 'p1',
  address: 'p1',
  rootId: 'r1',
  parentId: null,
  depth: 0,
  role: 'worker',
  sessionId: null,
  adapterId: null,
  model: null,
  state: 'idle',
  turnCount: 0,
  createdAt: 1,
  updatedAt: 1,
});

const coordMessage = () => ({
  id: 'm1',
  seq: 1,
  from: 'a',
  to: 'b',
  kind: 'notice',
  status: 'pending',
  body: '',
  createdAt: 1,
  resolvedAt: null,
});

const coordEvent = () => ({ seq: 1, type: 'test', data: {}, ts: 1 });
const coordState = () => ({ rootId: 'r1', key: 'k', value: null, version: 1, updatedBy: 'u', updatedAt: 1 });
const coordDiff = () => ({
  worktreePath: '/w',
  branch: 'b',
  baseCommit: 'abc',
  stat: '',
  patch: '',
  untracked: [],
});
const coordSnapshot = () => ({
  sessionId: null,
  rootId: null,
  selfParticipant: null,
  participants: [],
  messages: [],
  events: [],
  headSeq: 0,
  truncated: false,
  pendingAnswerCount: 0,
});

const serverInfo = () => ({
  name: 'd',
  version: '1',
  contractVersion: 4,
  startedAt: 1,
  cwd: '/w',
  turnTimeoutMs: 1,
  adapters: [adapterInfo()],
});

const evaluate = (id: CaseId): boolean => {
  if (id === 'decode_errors') {
    const decoder = schemaDecoder(v.object({ nested: v.object({ id: v.string() }) }));
    const valid = decoder({ nested: { id: 'x' } });
    if (valid.nested.id !== 'x') return false;
    try {
      decoder({ nested: {} });
      return false;
    } catch (error) {
      return (
        error instanceof WireDecodeError &&
        error.name === 'WireDecodeError' &&
        error.message.includes('nested.id')
      );
    }
  }
  if (id === 'decode_text_void_unknown') {
    return (
      decodeText('ok') === 'ok' &&
      throwsDecode(decodeText, 3) &&
      decodeVoid(undefined) === undefined &&
      decodeVoid(null) === undefined &&
      throwsDecode(decodeVoid, 'x') &&
      decodeUnknown({ a: 1 }) !== undefined
    );
  }
  if (id === 'wire_error') {
    const unauthorized = new WireError(401, 'UNAUTHORIZED', 'expired');
    const bad = new WireError(400, 'BAD', 'bad', 'fix');
    return (
      unauthorized instanceof Error &&
      unauthorized.name === 'WireError' &&
      unauthorized.status === 401 &&
      unauthorized.code === 'UNAUTHORIZED' &&
      unauthorized.hint === undefined &&
      unauthorized.isUnauthorized &&
      !bad.isUnauthorized &&
      bad.hint === 'fix'
    );
  }
  if (id === 'describe_error') {
    return (
      describeError(new WireError(400, 'BAD', 'Bad input')) === 'Bad input' &&
      describeError(new WireError(400, 'BAD', 'Bad input', 'Fix it')) === 'Bad input — Fix it' &&
      describeError(new WireError(400, 'BAD', 'Bad input', '')) === 'Bad input' &&
      describeError(new Error('boom')) === 'boom' &&
      describeError('plain') === 'plain'
    );
  }
  if (id === 'ui_subworkspace') {
    const decoder = schemaDecoder(subworkspaceSchema);
    const decoded = decoder({ cwd: '/w', name: 'w', kind: 'worktree', branch: 'main' });
    return (
      decoded.cwd === '/w' &&
      decoded.kind === 'worktree' &&
      subworkspaceDecoder(decoded).kind === 'worktree' &&
      throwsDecode(decoder, { cwd: '/w', name: 'w', kind: 'symlink' }) &&
      throwsDecode(decoder, { cwd: '/w', name: 'w' }) &&
      v.safeParse(paneLayoutNodeSchema, { type: 'slot', id: 's', slotIndex: 0 }).success &&
      v.safeParse(paneLayoutNodeSchema, { type: 'split', id: 'sp', orientation: 'horizontal', children: [] })
        .success &&
      !v.safeParse(paneLayoutNodeSchema, { type: 'split', id: 'sp', orientation: 'diagonal', children: [] })
        .success
    );
  }
  if (id === 'ui_pane_workspace') {
    const paneDecoder = schemaDecoder(paneSchema);
    const workspaceDecoderLocal = schemaDecoder(workspaceSchema);
    const pane = paneDecoder({
      id: 'p1',
      name: 'P',
      sessionIds: ['s1', 's2'],
      createdAt: 1,
      settings: { template: 'cols-2', slots: ['s1', null], sizes: { a: 50 }, maximizedSessionId: 's1' },
    });
    const workspace = workspaceDecoderLocal({
      id: 'w1',
      name: 'W',
      createdAt: 1,
      panes: [pane],
    });
    const coreWorkspace = workspaceDecoder(workspace);
    const corePanes = panesDecoder([pane]);
    return (
      pane.sessionIds.length === 2 &&
      pane.settings?.template === 'cols-2' &&
      workspace.panes?.length === 1 &&
      coreWorkspace.id === 'w1' &&
      corePanes[0]?.name === 'P' &&
      throwsDecode(paneDecoder, { id: 'p1', name: 'P', sessionIds: [1], createdAt: 1 }) &&
      throwsDecode(workspaceDecoderLocal, { id: 'w1', name: 'W', createdAt: 1, panes: [{ id: 1 }] })
    );
  }
  if (id === 'ui_fs_responses') {
    const dirs = schemaDecoder(fsDirsResponseSchema);
    const files = schemaDecoder(fsFilesResponseSchema);
    const dir = dirs({
      path: '/w',
      parent: null,
      home: '/w',
      entries: [{ name: 'src', path: '/w/src', isGitRepo: true, isWorktree: false }],
    });
    const listing = files({
      root: '/w',
      query: 'a',
      files: [{ name: 'a.ts', relPath: 'a.ts', mentionPath: 'a.ts', fullPath: '/w/a.ts', kind: 'file' }],
      truncated: false,
    });
    return (
      dir.entries.length === 1 &&
      fsDirsDecoder(dir).path === '/w' &&
      fsFilesDecoder(listing).files.length === 1 &&
      throwsDecode(dirs, { path: '/w', parent: null, home: '/w', entries: [{ name: 'x' }] }) &&
      throwsDecode(files, { root: '/w', query: '', files: [], truncated: 'no' })
    );
  }
  if (id === 'ui_attachments_auth') {
    const attachment = schemaDecoder(uploadedAttachmentSchema);
    const authStatus = schemaDecoder(authStatusResponseSchema);
    const authToken = schemaDecoder(authTokenResponseSchema);
    const uploaded = attachment({
      id: 'a1',
      name: 'a.png',
      mediaType: 'image/png',
      size: 1,
      uri: '/u',
      previewUrl: '/p',
      workspacePath: '.ansambel/attachments/a.png',
    });
    return (
      uploadedAttachmentDecoder(uploaded).workspacePath === '.ansambel/attachments/a.png' &&
      authStatusDecoder({ authEnabled: true, authenticated: true }).authEnabled &&
      authTokenResponseDecoder({ accessToken: 'tok', expiresAt: 1, expiresInSeconds: 60 }).accessToken ===
        'tok' &&
      throwsDecode(attachment, { id: 'a1', name: 'a' }) &&
      throwsDecode(authStatus, { authEnabled: true }) &&
      throwsDecode(authToken, { accessToken: 'tok', expiresAt: 'soon', expiresInSeconds: 1 })
    );
  }
  if (id === 'core_session') {
    const session = sessionDecoder(sessionFixture());
    const unlearnedFixture = { ...sessionFixture() };
    delete (unlearnedFixture as Record<string, unknown>)['availableEfforts'];
    const resumed = sessionDecoder({
      ...sessionFixture(),
      model: 'm2',
      permissionMode: 'ask',
      effort: 'high',
    });
    return (
      session.id === 's1' &&
      session.state === 'idle' &&
      session.workspaceId === 'w1' &&
      session.availableEfforts?.length === 0 &&
      sessionDecoder(unlearnedFixture).availableEfforts === undefined &&
      resumed.model === 'm2' &&
      resumed.permissionMode === 'ask' &&
      resumed.effort === 'high' &&
      throwsDecode(sessionDecoder, { ...sessionFixture(), state: 'bogus' }) &&
      throwsDecode(sessionDecoder, { ...sessionFixture(), workspaceId: undefined }) &&
      sessionDecoder({ ...sessionFixture(), state: 'done' }).state === 'done' &&
      !throwsDecode(loginResultDecoder, { ok: true, detail: 'ok' })
    );
  }
  if (id === 'core_messages') {
    const message = { id: 'm1', sessionId: 's1', seq: 1, at: 1, role: 'user', blocks: [] };
    const decoded = messagesDecoder([message]);
    const prompt = promptAcceptedDecoder({ sessionId: 's1', accepted: true, state: 'idle' });
    return (
      decoded.length === 1 &&
      decoded[0]?.role === 'user' &&
      prompt.accepted &&
      throwsDecode(messagesDecoder, [{ ...message, role: 'robot' }]) &&
      throwsDecode(messagesDecoder, [{ ...message, blocks: [{ type: 'unknown' }] }]) &&
      throwsDecode(promptAcceptedDecoder, { sessionId: 's1', accepted: false, state: 'idle' }) &&
      compactionOutcomeDecoder({ status: 'completed', tokensBefore: 1, tokensAfter: 2 }).status ===
        'completed' &&
      throwsDecode(compactionOutcomeDecoder, { status: 'weird' })
    );
  }
  if (id === 'core_prompts_views') {
    const draft = sessionDraftDecoder({ sessionId: 's1', text: '', references: [], updatedAt: 1 });
    const history = promptHistoryDecoder([
      { id: 1, sessionId: null, workspaceId: 'w1', text: 'hi', createdAt: 1 },
    ]);
    const view = viewDecoder({
      sessionId: 's1',
      view: 'full',
      source: 'dirijen-log',
      projectionHeadSeq: 0,
      markdown: '',
      lines: [],
      pointers: [],
      totalLines: 0,
      tokens: 0,
      truncated: false,
    });
    const native = nativeHistoryDecoder({ messages: [] });
    const pointer = pointerResolutionDecoder({
      sessionId: 's1',
      source: 'dirijen-log',
      projectionHeadSeq: 0,
      currentHeadSeq: 0,
      startLine: 0,
      endLine: 0,
      lines: [],
      markdown: '',
      stale: false,
      truncated: false,
    });
    const recallConfig = recallConfigDecoder({});
    const recallPreview = recallPreviewDecoder({ query: '', candidates: [], totalTokens: 0 });
    const recallStats = recallStatsDecoder({ sessions: 0, chunks: 0 });
    return (
      draft.sessionId === 's1' &&
      history.length === 1 &&
      view.view === 'full' &&
      native.messages.length === 0 &&
      pointer.stale === false &&
      recallConfig !== undefined &&
      recallPreview.query === '' &&
      recallStats.sessions === 0 &&
      throwsDecode(nativeHistoryDecoder, { messages: [{ id: 'x' }] })
    );
  }
  if (id === 'core_attention_policy') {
    const request = attentionListDecoder([
      {
        id: 'r1',
        sessionId: 's1',
        generation: 1,
        kind: 'permission',
        title: 'Allow?',
        createdAt: 1,
        canDefer: true,
      },
    ]);
    const answer = attentionAnswerDecoder({
      acceptance: 'accepted',
      requestId: 'r1',
      sessionId: 's1',
    });
    const policy = policyDecisionDecoder({ action: 'allow_once', rule: null, reason: 'ok' });
    const ruleDecision = policyDecisionDecoder({
      action: 'reject_once',
      rule: { source: 'policy', index: 2, match: 'git *' },
      reason: 'deny',
    });
    return (
      request.length === 1 &&
      request[0]?.kind === 'permission' &&
      answer.acceptance === 'accepted' &&
      policy.action === 'allow_once' &&
      ruleDecision.rule?.source === 'policy' &&
      throwsDecode(attentionListDecoder, [{ id: 'r1', kind: 'bogus' }]) &&
      throwsDecode(attentionAnswerDecoder, { acceptance: 'nope', requestId: 'r', sessionId: 's' }) &&
      throwsDecode(policyDecisionDecoder, { action: 'maybe', rule: null, reason: '' })
    );
  }
  if (id === 'core_logs_health') {
    const logs = logsResponseDecoder({
      entries: [{ id: 1, ts: 1, level: 'info', source: 'plugin:test', message: 'hi' }],
      lastId: 1,
    });
    return (
      logs.entries.length === 1 &&
      logEntryDecoder(logs.entries[0]).source === 'plugin:test' &&
      healthDecoder({ ok: true, version: '1', startedAt: 1, uptimeMs: 1 }).ok &&
      throwsDecode(logEntryDecoder, { id: 1, ts: 1, level: 'info', source: 'other', message: 'hi' }) &&
      throwsDecode(logEntryDecoder, { id: 1, ts: 1, level: 'trace', source: 'core', message: 'hi' }) &&
      throwsDecode(healthDecoder, { ok: true })
    );
  }
  if (id === 'core_commands_mcp') {
    const commands = commandsDecoder([{ name: '/help', description: 'Help', input: { hint: 'q' } }]);
    const mcp = mcpStatusDecoder([{ name: 'm', status: 'connected', source: 'config' }]);
    const models = adapterModelsDecoder([{ id: 'm1', name: 'M1', default: true, contextWindow: 100 }]);
    const quota = adapterQuotaDecoder([{ status: 'allowed', usedPercent: 10 }]);
    return (
      commands[0]?.name === '/help' &&
      mcp[0]?.status === 'connected' &&
      models[0]?.default === true &&
      quota[0]?.status === 'allowed' &&
      throwsDecode(commandsDecoder, [{ name: '/x' }]) &&
      throwsDecode(mcpStatusDecoder, [{ name: 'm', status: 'yes', source: 'config' }]) &&
      throwsDecode(adapterModelsDecoder, [{ name: 'no-id' }]) &&
      throwsDecode(adapterQuotaDecoder, [{ status: 'maybe' }])
    );
  }
  if (id === 'domain_adapters') {
    return (
      adapterDecoder(adapterInfo()).id === 'a1' &&
      adaptersListDecoder([adapterInfo()]).length === 1 &&
      adapterNativeDecoder([{ nativeId: 'n1' }])[0]?.nativeId === 'n1' &&
      adapterCommandsDecoder([{ name: '/x', description: 'X' }]).length === 1 &&
      adapterMcpServersDecoder([{ name: 'm', status: 'failed', source: 'runtime' }]).length === 1 &&
      loginResultDecoder({ ok: true, detail: 'done' }).ok &&
      throwsDecode(adapterDecoder, { id: 'a1', name: 'A1' }) &&
      throwsDecode(adaptersListDecoder, [{ ...adapterInfo(), tier: 'T9' }]) &&
      throwsDecode(adapterNativeDecoder, [{ title: 'missing-native-id' }])
    );
  }
  if (id === 'domain_managed_catalog') {
    const preview = {
      id: 'a1',
      displayName: 'A1',
      version: '1.0.0',
      contractVersion: 4,
      settingsSchema: null,
      source: '/p',
    };
    return (
      adapterCatalogDecoder({ adapters: [managedAdapter()] }).adapters.length === 1 &&
      adapterInstallPreviewDecoder(preview).id === 'a1' &&
      adapterInstallResponseDecoder({ adapter: managedAdapter(), preview: null, restartRequired: false })
        .restartRequired === false &&
      adapterToggleDecoder({ adapter: managedAdapter(), restartRequired: true }).restartRequired &&
      removedDecoder({ removed: true }).removed &&
      adapterIntegrationsDecoder({ integrations: [], adapters: [] }).integrations.length === 0 &&
      adapterIntegrationInstallDecoder({ results: [] }).results.length === 0 &&
      throwsDecode(adapterCatalogDecoder, { adapters: [{ id: 'x' }] }) &&
      throwsDecode(adapterInstallPreviewDecoder, { ...preview, contractVersion: '4' }) &&
      throwsDecode(adapterToggleDecoder, { adapter: managedAdapter() }) &&
      throwsDecode(removedDecoder, { removed: 'yes' })
    );
  }
  if (id === 'domain_plugins') {
    return (
      pluginListDecoder({ plugins: [pluginSnapshot()], safeMode: false }).plugins.length === 1 &&
      pluginBootstrapDecoder({ plugins: [], safeMode: true }).safeMode === true &&
      pluginToggleDecoder({ plugin: pluginSnapshot(), restartRequired: false }).plugin.id === 'p1' &&
      pluginReorderDecoder({ plugins: [pluginSnapshot()] }).plugins.length === 1 &&
      pluginSettingsDecoder({ plugin: pluginSnapshot() }).plugin.id === 'p1' &&
      pluginInstallPreviewDecoder({ plugin: pluginPreview(), preview: true, restartRequired: false })
        .preview &&
      pluginInstallDecoder({ plugin: pluginPreview(), restartRequired: false }).plugin.id === 'p1' &&
      throwsDecode(pluginListDecoder, { plugins: [{ id: 'p1' }], safeMode: false }) &&
      throwsDecode(pluginListDecoder, {
        plugins: [{ ...pluginSnapshot(), layer: 'unknown-layer' }],
        safeMode: false,
      }) &&
      throwsDecode(pluginListDecoder, {
        plugins: [{ ...pluginSnapshot(), sourceType: 'unknown-source' }],
        safeMode: false,
      }) &&
      throwsDecode(pluginToggleDecoder, { plugin: pluginSnapshot() }) &&
      throwsDecode(pluginInstallPreviewDecoder, {
        plugin: pluginPreview(),
        preview: false,
        restartRequired: false,
      })
    );
  }
  if (id === 'domain_plugin_kv') {
    return (
      pluginKvGetDecoder({ scope: 'global', entries: { k: 1 } }).scope === 'global' &&
      pluginKvGetDecoder({ scope: 'workspace:w1', key: 'k', value: 1 }).key === 'k' &&
      pluginKvPutDecoder({ scope: 'session:s1', key: 'k', value: 1 }).value === 1 &&
      pluginKvDeleteDecoder({ deleted: true }).deleted &&
      throwsDecode(pluginKvGetDecoder, { scope: 'workspace' }) &&
      throwsDecode(pluginKvPutDecoder, { scope: 'session', key: 'k', value: 1 }) &&
      throwsDecode(pluginKvDeleteDecoder, { deleted: 1 })
    );
  }
  if (id === 'feature_files') {
    return (
      filesListDecoder({
        kind: 'directory',
        path: '/w',
        entries: [{ name: 'a.ts', path: 'a.ts', kind: 'file', fileKind: 'text', size: 3, mtimeMs: 1 }],
        truncated: false,
        total: 1,
      }).entries.length === 1 &&
      filesTextDecoder({
        kind: 'text',
        path: '/w/a.ts',
        fileKind: 'text',
        text: 'hi',
        size: 2,
        mtimeMs: 1,
        truncated: false,
        binary: false,
      }).text === 'hi' &&
      filesSearchDecoder({
        kind: 'search',
        query: 'a',
        matches: [{ path: '/w/a.ts', name: 'a.ts' }],
        truncated: false,
      }).matches.length === 1 &&
      throwsDecode(filesListDecoder, { kind: 'file', path: '', entries: [], truncated: false, total: 0 }) &&
      throwsDecode(filesListDecoder, {
        kind: 'directory',
        path: '',
        entries: [{ name: 'a', path: 'a', kind: 'socket' }],
        truncated: false,
        total: 0,
      }) &&
      throwsDecode(filesTextDecoder, {
        kind: 'text',
        path: '',
        fileKind: 'bogus',
        text: '',
        size: 0,
        mtimeMs: 0,
        truncated: false,
        binary: false,
      })
    );
  }
  if (id === 'feature_git') {
    return (
      gitContextDecoder({ cwd: '/w', isGitRepo: true, branch: 'main' }).isGitRepo &&
      gitHistoryDecoder({
        state: 'ok',
        commits: [{ sha: 'a', shortSha: 'a', subject: 's', author: 'a', date: 'd' }],
      }).state === 'ok' &&
      gitHistoryDecoder({ state: 'error', code: 'E', message: 'm' }).state === 'error' &&
      gitStatusDecoder({ state: 'ok', files: [], omittedFiles: 0 }).state === 'ok' &&
      gitPatchDecoder({ state: 'ok', patches: '', fragments: [] }).state === 'ok' &&
      gitBlobDecoder({ state: 'ok', text: '', truncated: false }).state === 'ok' &&
      gitBlobDecoder({ state: 'vetoed', reason: 'binary' }).state === 'vetoed' &&
      throwsDecode(gitContextDecoder, { cwd: '/w', isGitRepo: 'yes' }) &&
      throwsDecode(gitHistoryDecoder, { state: 'wat' }) &&
      throwsDecode(gitStatusDecoder, { state: 'ok', files: [{ path: 'a' }], omittedFiles: 0 }) &&
      throwsDecode(gitBlobDecoder, { state: 'error' })
    );
  }
  if (id === 'feature_coordination') {
    const profile = coordProfile();
    const run = coordRun();
    const participant = coordParticipant();
    const message = coordMessage();
    const state = coordState();
    const event = coordEvent();
    return (
      coordinationCatalogDecoder({ entries: [profile] }).entries.length === 1 &&
      coordinationCatalogDecoder({ entries: [{ ...profile, source: 'team' }] }).entries[0]?.source ===
        'team' &&
      coordinationCatalogGetDecoder({ entry: profile, profile: null }).entry?.id === 'cp' &&
      coordinationRecommendDecoder({ recommendations: [profile] }).recommendations.length === 1 &&
      coordinationDiscoverDecoder({ adapters: [] }).adapters.length === 0 &&
      coordinationEntryDecoder({ entry: profile }).entry.id === 'cp' &&
      coordinationRemovedDecoder({ removed: true }).removed &&
      coordinationRunsDecoder({ runs: [run] }).runs.length === 1 &&
      coordinationRunDecoder({ run }).run.id === 'r1' &&
      coordinationSnapshotDecoder(coordSnapshot()).truncated === false &&
      coordinationStateListDecoder({ entries: [state] }).entries.length === 1 &&
      coordinationStateGetDecoder({ entry: null }).entry === null &&
      coordinationStatePutDecoder({ entry: state }).entry.version === 1 &&
      coordinationDeletedDecoder({ deleted: true }).deleted &&
      coordinationParticipantsDecoder({ participants: [participant] }).participants.length === 1 &&
      coordinationParticipantDetailDecoder({ participant, workspace: null, pendingMessages: [] }).participant
        .id === 'p1' &&
      coordinationWorkspaceDiffDecoder(coordDiff()).untracked.length === 0 &&
      coordinationParticipantCancelDecoder({ participant: null }).participant === null &&
      coordinationIntegrateDecoder({ status: 'integrated' }).status === 'integrated' &&
      coordinationMessagesDecoder({ messages: [message] }).messages[0]?.id === 'm1' &&
      coordinationJournalDecoder({ headSeq: 0, events: [], truncated: false }).headSeq === 0 &&
      coordinationJournalEventDecoder({ event }).event.seq === 1 &&
      coordinationMessageDecoder({ message }).message.seq === 1 &&
      throwsDecode(coordinationCatalogDecoder, { entries: [{ ...profile, costTier: 'gold' }] }) &&
      throwsDecode(coordinationRunDecoder, { run: { ...run, state: 'paused' } }) &&
      throwsDecode(coordinationMessageDecoder, { message: { ...message, status: 'lost' } }) &&
      throwsDecode(coordinationParticipantsDecoder, { participants: [{ id: 'p1' }] })
    );
  }
  if (id === 'feature_server_stream') {
    const info = serverInfo();
    const agent = {
      stream: 'agent',
      seq: 1,
      at: 1,
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      event: { type: 'text' },
    };
    const runtime = { stream: 'runtime', seq: 2, at: 1, sessionId: null, event: { type: 'x' } };
    const plugin = {
      stream: 'plugin',
      seq: 3,
      at: 1,
      sessionId: null,
      pluginId: 'p1',
      event: { type: 'e', data: 1 },
    };
    const pane = {
      stream: 'pane',
      seq: 4,
      at: 1,
      sessionId: null,
      paneId: 'p1',
      event: { type: 'pane.created', pane: paneFixture() },
    };
    return (
      serverInfoDecoder(info).adapters.length === 1 &&
      streamItemDecoder(agent).stream === 'agent' &&
      streamItemDecoder(runtime).stream === 'runtime' &&
      streamItemDecoder(plugin).stream === 'plugin' &&
      streamItemDecoder(pane).stream === 'pane' &&
      logStreamEntryDecoder({ id: 1, ts: 1, level: 'warn', source: 'core', message: 'm' }).level === 'warn' &&
      throwsDecode(serverInfoDecoder, { ...info, adapters: [{ id: 'a1' }] }) &&
      throwsDecode(streamItemDecoder, { stream: 'unknown', seq: 1, at: 1 }) &&
      throwsDecode(streamItemDecoder, { ...agent, event: {} }) &&
      throwsDecode(streamItemDecoder, { ...pane, event: { type: 'pane.created', pane: { id: 1 } } })
    );
  }
  return (
    bootstrapDecoder({
      info: serverInfo(),
      sessions: [sessionFixture()],
      workspaces: [workspaceFixture()],
      panes: [paneFixture()],
    }).sessions.length === 1 &&
    worktreeCreateDecoder({
      workspace: workspaceFixture(),
      subworkspace: { cwd: '/w', name: 'w', kind: 'folder' },
    }).subworkspace.kind === 'folder' &&
    objectDecoder({ a: 1 }) !== undefined &&
    unknownArrayDecoder([1, 'x']).length === 2 &&
    throwsDecode(bootstrapDecoder, {
      info: serverInfo(),
      sessions: [{}],
      workspaces: [workspaceFixture()],
      panes: [paneFixture()],
    }) &&
    throwsDecode(worktreeCreateDecoder, {
      workspace: workspaceFixture(),
      subworkspace: { cwd: '/w', name: 'w', kind: 'other' },
    }) &&
    authRefreshDecoder({ accessToken: 't', expiresAt: 1 }).accessToken === 't'
  );
};

export const checkWireCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const wireCasesHold = () => lastCase === 'none' || caseHolds;
