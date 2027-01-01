/**
 * Declarative server-hook contracts.
 *
 * `HOOK_SPECS` is the single source of truth for built-in hook names, typed
 * payloads, timing (`kind`), veto eligibility (`veto`) and rewritable payload
 * keys (`mutable`). Adding a built-in hook is one table entry; `HookName`,
 * `HookPayloadMap` and the runtime helpers in `hooks.ts` derive from it.
 *
 * Plugin-owned hooks stay open-ended under the `plugin.${string}` namespace and
 * use `unknown` payloads.
 */
import type { WorkspaceFsDirsResponse } from '@dirijen/platform';
import type {
  Acceptance,
  AttentionOutcome,
  CompactionOutcome,
  Session as CoreSession,
  LoginResult,
  Message,
  PromptOpts,
  RecallPreview,
  RecallScope,
  SessionDigest,
  SessionDigestOpts,
  SessionSearchHit,
  SessionView,
  SessionViewOptions,
  Turn,
} from '@dirijen/protocol';
import type { AdapterIntegrationInstallResult } from '../contracts/adapters.ts';
import type {
  CreatePaneBody,
  Pane,
  PluginSnapshot,
  SessionDraft,
  StreamItem,
  Subworkspace,
  UpdatePaneBody,
  UploadedAttachment,
  Session as WebSession,
  Workspace,
  WorkspacePane,
} from '../contracts/api.ts';
import type {
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordStateEntryDto,
} from '../contracts/coordination.ts';
import type { DelegationDto } from '../contracts/delegation.ts';
import type { PromptReference } from '../contracts/prompt-reference.ts';
import type {
  AgentBeforeLaunchPayload,
  AgentBeforePromptPayload,
  AgentToolsAfterExecutePayload,
  AgentToolsBeforeExecutePayload,
  CoordAfterIntegratePayload,
  CoordAfterRecipeRemovePayload,
  CoordAfterRecipeUpsertPayload,
  CoordBeforeCancelPayload,
  CoordBeforeCatalogRemovePayload,
  CoordBeforeCatalogUpsertPayload,
  CoordBeforeDispatchPayload,
  CoordBeforeEscalatePayload,
  CoordBeforeIntegratePayload,
  CoordBeforeMessagePayload,
  CoordBeforeRecipeCompilePayload,
  CoordBeforeRecipeRemovePayload,
  CoordBeforeRecipeUpsertPayload,
  CoordBeforeRunCreatePayload,
  CoordBeforeSettlePayload,
  CoordBeforeSpawnPayload,
  CoordBeforeStateDeletePayload,
  CoordBeforeStateWritePayload,
  CoordBeforeWakePayload,
  CoordCatalogEntryPayload,
} from './hook-coord-payloads.ts';

export type * from './hook-coord-payloads.ts';
/** How a hook participates in an operation: pre-transform/veto, post-transform, or observe-only. */
export type HookKind = 'before' | 'after' | 'notify';
export type HookSpec<TPayload extends object = Record<string, unknown>> = {
  readonly kind: HookKind;
  /** Payload keys a hook may rewrite; omitted defaults to every non-control key (`cancel`, `reason` excluded). */
  readonly mutable?: readonly string[];
  /** Whether `{ cancel: true, reason? }` vetoes are honored; defaults true for `before` hooks. */
  readonly veto?: boolean;
  /**
   * Actual timing when it differs from the name prefix. `messages.beforeRespond`
   * is the response-shaping case: it runs after the projection is read and
   * before the response is sent, under a compatibility `before*` name.
   */
  readonly phase?: 'before' | 'after';
  /** Type-only payload carrier; absent at runtime. */
  readonly payloadType?: TPayload;
};
const defineHook = <TPayload extends object>(
  spec: Omit<HookSpec<TPayload>, 'payloadType'>,
): HookSpec<TPayload> => ({ veto: spec.kind === 'before', ...spec });
// --- payload contracts (named, open where routes already accept extra fields) ---
export type SessionBeforeCreatePayload = {
  body: Record<string, unknown>;
  workspace?: Workspace;
  source?: 'fork' | 'resume-native';
  parentId?: string;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type SessionAfterCreatePayload = {
  session: CoreSession;
  workspace?: Workspace;
  source?: 'fork' | 'resume-native';
  parentId?: string;
  [key: string]: unknown;
};
export type SessionBeforeUpdatePayload = {
  sessionId: string;
  action: string;
  model?: string | null;
  permissionMode?: string | null;
  effort?: string | null;
  optionId?: string;
  value?: string | boolean;
  title?: string;
  archived?: boolean;
  workspaceId?: string;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type SessionAfterUpdatePayload = {
  sessionId: string;
  action: string;
  session: WebSession;
  [key: string]: unknown;
};
export type SessionBeforeActionPayload = {
  sessionId: string;
  action: string;
  command?: string;
  taskId?: string;
  turnId?: string;
  text?: string;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type SessionAfterActionPayload = {
  sessionId: string;
  action: string;
  outcome?: CompactionOutcome;
  [key: string]: unknown;
};
export type SessionBeforePromptPayload = {
  sessionId: string;
  text: string;
  source?: string;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type SessionAfterPromptPayload = {
  sessionId: string;
  turn?: Turn;
  queued?: boolean;
  source?: string;
  [key: string]: unknown;
};
export type SessionBeforeDeletePayload = {
  sessionId: string;
  reason?: string;
  cancel?: boolean;
  [key: string]: unknown;
};
export type SessionAfterDeletePayload = {
  sessionId: string;
  reason?: string;
  [key: string]: unknown;
};
export type SessionBeforeDraftSavePayload = {
  sessionId: string;
  text: string;
  references: PromptReference[];
  cancel?: boolean;
  reason?: string;
};
export type SessionAfterDraftSavePayload = { sessionId: string; draft: SessionDraft };
export type SessionBeforeDraftDeletePayload = {
  sessionId: string;
  cancel?: boolean;
  reason?: string;
};
export type SessionAfterDraftDeletePayload = { sessionId: string };
export type SessionSearchHookQuery = {
  q: string;
  adapterId?: string;
  cwd?: string;
  limit?: number;
  mode?: 'keyword' | 'regex';
  pattern?: string;
  scope?: RecallScope;
  workspaceId?: string;
  [key: string]: unknown;
};
export type SessionsBeforeSearchPayload = {
  query: SessionSearchHookQuery;
  cancel?: boolean;
  reason?: string;
};
export type SessionsAfterSearchPayload = { query: SessionSearchHookQuery; hits: SessionSearchHit[] };
export type SessionsBeforeRecallPayload = {
  sessionId: string;
  opts: SessionDigestOpts;
  cancel?: boolean;
  reason?: string;
};
export type SessionsAfterRecallPayload = { sessionId: string; digest: SessionDigest };
export type SessionsBeforeViewPayload = {
  sessionId: string;
  opts: SessionViewOptions;
  cancel?: boolean;
  reason?: string;
};
export type SessionsAfterViewPayload = { sessionId: string; view: SessionView };
export type RecallPreviewOptions = SessionViewOptions & {
  maxSessions?: number;
  maxTokens?: number;
  scope?: RecallScope;
};
/**
 * One optional-field contract for `recall.beforeInject` on both call paths:
 * prompt-context passes `text` / `references` / `recall`; recall preview passes
 * `opts`. Vetoes (`{ cancel: true, reason? }`) throw the same `409 INVALID_STATE`
 * denial on both paths.
 */
export type RecallBeforeInjectPayload = {
  sessionId: string;
  /** Prompt path: effective prompt text at injection time (rewritable). */
  text?: string;
  /** Prompt path: session context references that may be filtered/rewritten. */
  references?: unknown[];
  /** Prompt path: recall options (`PromptOpts['recall']`). */
  recall?: PromptOpts['recall'];
  /** Recall preview path: preview/view options. */
  opts?: RecallPreviewOptions;
  /** Retained optional compatibility field for preview metadata. */
  preview?: unknown;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type RecallAfterInjectPayload = {
  sessionId: string;
  preview?: RecallPreview;
  references?: unknown[];
  context?: string;
};
export type AttentionOnRequestPayload = { sessionId: string; request: unknown };
export type AttentionBeforeAnswerPayload = {
  requestId: string;
  sessionId: string;
  outcome: AttentionOutcome;
  cancel?: boolean;
  reason?: string;
};
export type AttentionAfterAnswerPayload = {
  requestId: string;
  sessionId: string;
  outcome: AttentionOutcome;
  acceptance: Acceptance;
};
export type WorkspaceBeforeCreatePayload = {
  body: { name: string };
  cancel?: boolean;
  reason?: string;
};
export type WorkspaceAfterCreatePayload = { workspace: Workspace };
export type WorkspaceBeforeUpdatePayload = {
  workspaceId: string;
  body: { name?: string; panes?: WorkspacePane[] };
  cancel?: boolean;
  reason?: string;
};
export type WorkspaceAfterUpdatePayload = { workspace: Workspace };
export type WorkspaceBeforeDeletePayload = {
  workspaceId: string;
  cancel?: boolean;
  reason?: string;
};
export type WorkspaceAfterDeletePayload = { workspaceId: string };
export type WorktreeBeforeCreatePayload = {
  workspaceId: string;
  repoCwd?: string;
  branch: string;
  baseBranch?: string;
  cancel?: boolean;
  reason?: string;
};
export type WorktreeAfterCreatePayload = { workspace: Workspace; subworkspace: Subworkspace };
export type WorktreeBeforeDeletePayload = {
  workspaceId: string;
  worktreeCwd: string;
  force: boolean;
  cancel?: boolean;
  reason?: string;
};
export type WorktreeAfterDeletePayload = { workspaceId: string; worktreeCwd: string };
export type PaneBeforeCreatePayload = { body: CreatePaneBody; cancel?: boolean; reason?: string };
export type PaneAfterCreatePayload = { pane: Pane };
export type PaneBeforeUpdatePayload = {
  paneId: string;
  body: UpdatePaneBody;
  cancel?: boolean;
  reason?: string;
};
export type PaneAfterUpdatePayload = { pane: Pane };
export type PaneBeforeDeletePayload = { paneId: string; cancel?: boolean; reason?: string };
export type PaneAfterDeletePayload = { paneId: string };
export type AttachmentBeforeUploadPayload = {
  size: number;
  name?: string;
  mediaType?: string;
  cancel?: boolean;
  reason?: string;
};
export type AttachmentAfterUploadPayload = { attachment: UploadedAttachment };
export type AttachmentBeforeDeletePayload = {
  attachmentId: string;
  cancel?: boolean;
  reason?: string;
};
export type AttachmentAfterDeletePayload = { attachmentId: string; removed: boolean };
export type PolicyBeforeUpdatePayload = {
  source: 'inline' | 'file';
  file?: string;
  rules: unknown[];
  cancel?: boolean;
  reason?: string;
};
export type PolicyAfterUpdatePayload = {
  source: 'inline' | 'file';
  file?: string;
  rules: unknown[];
};
export type FsBeforeCreateDirPayload = {
  parent?: string | undefined;
  name: string;
  cancel?: boolean;
  reason?: string;
};
export type FsAfterCreateDirPayload = { directory: WorkspaceFsDirsResponse };
export type PluginBeforeInstallPayload = {
  pluginId: string;
  sourcePath: string;
  overwrite: boolean;
  manifest: unknown;
  cancel?: boolean;
  reason?: string;
};
export type PluginAfterInstallPayload = { plugin: unknown; restartRequired: boolean };
export type PluginBeforeReorderPayload = { order: string[]; cancel?: boolean; reason?: string };
export type PluginAfterReorderPayload = { plugins: PluginSnapshot[] };
export type PluginBeforeEnablePayload = { pluginId: string; cancel?: boolean; reason?: string };
export type PluginAfterEnablePayload = { plugin: unknown; restartRequired: boolean };
export type PluginBeforeDisablePayload = { pluginId: string; cancel?: boolean; reason?: string };
export type PluginAfterDisablePayload = { plugin: unknown; restartRequired: boolean };
export type PluginBeforeReloadPayload = { pluginId: string; cancel?: boolean; reason?: string };
export type PluginAfterReloadPayload = { plugin: unknown; rev?: string };
export type PluginBeforeUpdateSettingsPayload = {
  pluginId: string;
  settings: Record<string, unknown>;
  cancel?: boolean;
  reason?: string;
};
export type PluginAfterUpdateSettingsPayload = { plugin: PluginSnapshot };
export type PluginBeforeUninstallPayload = {
  pluginId: string;
  sourcePath?: string;
  cancel?: boolean;
  reason?: string;
};
export type PluginAfterUninstallPayload = { pluginId: string; sourcePath?: string };
export type AdapterBeforeInstallPayload = {
  adapterId: string;
  source: string;
  overwrite: boolean;
  preview: boolean;
  settings?: Record<string, unknown>;
  cancel?: boolean;
  reason?: string;
};
export type AdapterAfterInstallPayload = { adapter: unknown; restartRequired: false };
export type AdapterBeforeEnablePayload = { adapterId: string; cancel?: boolean; reason?: string };
export type AdapterAfterEnablePayload = { adapter: unknown; restartRequired: false };
export type AdapterBeforeDisablePayload = {
  adapterId: string;
  force: boolean;
  cancel?: boolean;
  reason?: string;
};
export type AdapterAfterDisablePayload = { adapter: unknown; restartRequired: false };
export type AdapterBeforeReloadPayload = { adapterId: string; cancel?: boolean; reason?: string };
export type AdapterAfterReloadPayload = { adapter: unknown; restartRequired: false };
export type AdapterBeforeProbePayload = { adapterId: string; cancel?: boolean; reason?: string };
export type AdapterAfterProbePayload = { adapter: unknown; restartRequired: false };
export type AdapterBeforeLoginPayload = { adapterId: string; cancel?: boolean; reason?: string };
export type AdapterAfterLoginPayload = { adapterId: string; result: LoginResult };
export type AdapterBeforeUpdateSettingsPayload = {
  adapterId: string;
  settings: Record<string, unknown>;
  cancel?: boolean;
  reason?: string;
};
export type AdapterAfterUpdateSettingsPayload = { adapter: unknown; restartRequired: false };
export type AdapterBeforeUninstallPayload = {
  adapterId: string;
  cancel?: boolean;
  reason?: string;
};
export type AdapterAfterUninstallPayload = { adapterId: string; removed: boolean };
export type AdapterBeforeIntegrationInstallPayload = {
  adapterIds: string[];
  integrationIds: string[];
  cwd?: string;
  cancel?: boolean;
  reason?: string;
};
export type AdapterAfterIntegrationInstallPayload = { results: AdapterIntegrationInstallResult[] };
/**
 * Response-shaping hook: runs after the message snapshot/export projection is
 * built and before the HTTP response is sent. It may rewrite `messages`, may be
 * vetoed with `{ cancel: true, reason? }` (409 INVALID_STATE), and keeps the
 * historical `messages.beforeRespond` name for plugin compatibility.
 */
export type MessagesBeforeRespondPayload = {
  sessionId: string;
  messages: readonly Message[];
  /** True when serving `GET /api/sessions/:id/export`. */
  export?: boolean;
  cancel?: boolean;
  reason?: string;
  [key: string]: unknown;
};
export type EventsOnPublishPayload = {
  item?: StreamItem;
  stream?: string;
  pluginId?: string;
  event?: { type?: string; data?: unknown };
  sessionId?: string | null;
  cancel?: boolean;
  reason?: string;
};
export const HOOK_SPECS = {
  'session.beforeCreate': defineHook<SessionBeforeCreatePayload>({ kind: 'before' }),
  'session.afterCreate': defineHook<SessionAfterCreatePayload>({ kind: 'after' }),
  'session.beforeUpdate': defineHook<SessionBeforeUpdatePayload>({ kind: 'before' }),
  'session.afterUpdate': defineHook<SessionAfterUpdatePayload>({ kind: 'after' }),
  'session.beforeAction': defineHook<SessionBeforeActionPayload>({ kind: 'before' }),
  'session.afterAction': defineHook<SessionAfterActionPayload>({ kind: 'after' }),
  'session.beforePrompt': defineHook<SessionBeforePromptPayload>({
    kind: 'before',
    mutable: ['text'],
  }),
  'session.afterPrompt': defineHook<SessionAfterPromptPayload>({ kind: 'after', mutable: ['turn'] }),
  'session.beforeDelete': defineHook<SessionBeforeDeletePayload>({ kind: 'before' }),
  'session.afterDelete': defineHook<SessionAfterDeletePayload>({ kind: 'after' }),
  'session.beforeDraftSave': defineHook<SessionBeforeDraftSavePayload>({
    kind: 'before',
    mutable: ['text', 'references'],
  }),
  'session.afterDraftSave': defineHook<SessionAfterDraftSavePayload>({ kind: 'after' }),
  'session.beforeDraftDelete': defineHook<SessionBeforeDraftDeletePayload>({ kind: 'before' }),
  'session.afterDraftDelete': defineHook<SessionAfterDraftDeletePayload>({ kind: 'after' }),
  'sessions.beforeSearch': defineHook<SessionsBeforeSearchPayload>({ kind: 'before' }),
  'sessions.afterSearch': defineHook<SessionsAfterSearchPayload>({ kind: 'after' }),
  'sessions.beforeRecall': defineHook<SessionsBeforeRecallPayload>({ kind: 'before' }),
  'sessions.afterRecall': defineHook<SessionsAfterRecallPayload>({ kind: 'after' }),
  'sessions.beforeView': defineHook<SessionsBeforeViewPayload>({ kind: 'before' }),
  'sessions.afterView': defineHook<SessionsAfterViewPayload>({ kind: 'after' }),
  'recall.beforeInject': defineHook<RecallBeforeInjectPayload>({
    kind: 'before',
    mutable: ['text', 'preview', 'references', 'recall', 'opts'],
  }),
  'recall.afterInject': defineHook<RecallAfterInjectPayload>({
    kind: 'after',
    mutable: ['preview', 'references', 'context'],
  }),
  'attention.onRequest': defineHook<AttentionOnRequestPayload>({ kind: 'notify' }),
  'attention.beforeAnswer': defineHook<AttentionBeforeAnswerPayload>({
    kind: 'before',
    mutable: ['outcome'],
  }),
  'attention.afterAnswer': defineHook<AttentionAfterAnswerPayload>({ kind: 'after' }),
  'workspace.beforeCreate': defineHook<WorkspaceBeforeCreatePayload>({ kind: 'before' }),
  'workspace.afterCreate': defineHook<WorkspaceAfterCreatePayload>({ kind: 'after' }),
  'workspace.beforeUpdate': defineHook<WorkspaceBeforeUpdatePayload>({ kind: 'before' }),
  'workspace.afterUpdate': defineHook<WorkspaceAfterUpdatePayload>({ kind: 'after' }),
  'workspace.beforeDelete': defineHook<WorkspaceBeforeDeletePayload>({ kind: 'before' }),
  'workspace.afterDelete': defineHook<WorkspaceAfterDeletePayload>({ kind: 'after' }),
  'worktree.beforeCreate': defineHook<WorktreeBeforeCreatePayload>({ kind: 'before' }),
  'worktree.afterCreate': defineHook<WorktreeAfterCreatePayload>({ kind: 'after' }),
  'worktree.beforeDelete': defineHook<WorktreeBeforeDeletePayload>({ kind: 'before' }),
  'worktree.afterDelete': defineHook<WorktreeAfterDeletePayload>({ kind: 'after' }),
  'pane.beforeCreate': defineHook<PaneBeforeCreatePayload>({ kind: 'before', mutable: ['body'] }),
  'pane.afterCreate': defineHook<PaneAfterCreatePayload>({ kind: 'after', mutable: ['pane'] }),
  'pane.beforeUpdate': defineHook<PaneBeforeUpdatePayload>({ kind: 'before', mutable: ['body'] }),
  'pane.afterUpdate': defineHook<PaneAfterUpdatePayload>({ kind: 'after', mutable: ['pane'] }),
  'pane.beforeDelete': defineHook<PaneBeforeDeletePayload>({ kind: 'before' }),
  'pane.afterDelete': defineHook<PaneAfterDeletePayload>({ kind: 'after' }),
  'attachment.beforeUpload': defineHook<AttachmentBeforeUploadPayload>({
    kind: 'before',
    mutable: ['name', 'mediaType'],
  }),
  'attachment.afterUpload': defineHook<AttachmentAfterUploadPayload>({ kind: 'after' }),
  'attachment.beforeDelete': defineHook<AttachmentBeforeDeletePayload>({ kind: 'before' }),
  'attachment.afterDelete': defineHook<AttachmentAfterDeletePayload>({ kind: 'after' }),
  'policy.beforeUpdate': defineHook<PolicyBeforeUpdatePayload>({ kind: 'before' }),
  'policy.afterUpdate': defineHook<PolicyAfterUpdatePayload>({ kind: 'after' }),
  'fs.beforeCreateDir': defineHook<FsBeforeCreateDirPayload>({
    kind: 'before',
    mutable: ['parent', 'name'],
  }),
  'fs.afterCreateDir': defineHook<FsAfterCreateDirPayload>({ kind: 'after' }),
  'plugin.beforeInstall': defineHook<PluginBeforeInstallPayload>({ kind: 'before' }),
  'plugin.afterInstall': defineHook<PluginAfterInstallPayload>({ kind: 'after' }),
  'plugin.beforeEnable': defineHook<PluginBeforeEnablePayload>({ kind: 'before' }),
  'plugin.afterEnable': defineHook<PluginAfterEnablePayload>({ kind: 'after' }),
  'plugin.beforeDisable': defineHook<PluginBeforeDisablePayload>({ kind: 'before' }),
  'plugin.afterDisable': defineHook<PluginAfterDisablePayload>({ kind: 'after' }),
  'plugin.beforeReload': defineHook<PluginBeforeReloadPayload>({ kind: 'before' }),
  'plugin.afterReload': defineHook<PluginAfterReloadPayload>({ kind: 'after' }),
  'plugin.beforeReorder': defineHook<PluginBeforeReorderPayload>({
    kind: 'before',
    mutable: ['order'],
  }),
  'plugin.afterReorder': defineHook<PluginAfterReorderPayload>({ kind: 'after' }),
  'plugin.beforeUpdateSettings': defineHook<PluginBeforeUpdateSettingsPayload>({
    kind: 'before',
    mutable: ['settings'],
  }),
  'plugin.afterUpdateSettings': defineHook<PluginAfterUpdateSettingsPayload>({ kind: 'after' }),
  'plugin.beforeUninstall': defineHook<PluginBeforeUninstallPayload>({ kind: 'before' }),
  'plugin.afterUninstall': defineHook<PluginAfterUninstallPayload>({ kind: 'after' }),
  'adapter.beforeInstall': defineHook<AdapterBeforeInstallPayload>({ kind: 'before' }),
  /** Harnesses never need a restart to apply, so `restartRequired` is always false. */
  'adapter.afterInstall': defineHook<AdapterAfterInstallPayload>({ kind: 'after' }),
  'adapter.beforeEnable': defineHook<AdapterBeforeEnablePayload>({ kind: 'before' }),
  'adapter.afterEnable': defineHook<AdapterAfterEnablePayload>({ kind: 'after' }),
  'adapter.beforeDisable': defineHook<AdapterBeforeDisablePayload>({ kind: 'before' }),
  'adapter.afterDisable': defineHook<AdapterAfterDisablePayload>({ kind: 'after' }),
  'adapter.beforeReload': defineHook<AdapterBeforeReloadPayload>({ kind: 'before' }),
  'adapter.afterReload': defineHook<AdapterAfterReloadPayload>({ kind: 'after' }),
  'adapter.beforeProbe': defineHook<AdapterBeforeProbePayload>({ kind: 'before' }),
  'adapter.afterProbe': defineHook<AdapterAfterProbePayload>({ kind: 'after' }),
  'adapter.beforeLogin': defineHook<AdapterBeforeLoginPayload>({ kind: 'before' }),
  'adapter.afterLogin': defineHook<AdapterAfterLoginPayload>({ kind: 'after' }),
  'adapter.beforeUpdateSettings': defineHook<AdapterBeforeUpdateSettingsPayload>({
    kind: 'before',
    mutable: ['settings'],
  }),
  'adapter.afterUpdateSettings': defineHook<AdapterAfterUpdateSettingsPayload>({ kind: 'after' }),
  'adapter.beforeUninstall': defineHook<AdapterBeforeUninstallPayload>({ kind: 'before' }),
  'adapter.afterUninstall': defineHook<AdapterAfterUninstallPayload>({ kind: 'after' }),
  'adapter.beforeIntegrationInstall': defineHook<AdapterBeforeIntegrationInstallPayload>({
    kind: 'before',
    mutable: ['adapterIds', 'integrationIds', 'cwd'],
  }),
  'adapter.afterIntegrationInstall': defineHook<AdapterAfterIntegrationInstallPayload>({
    kind: 'after',
    mutable: ['results'],
  }),
  'messages.beforeRespond': defineHook<MessagesBeforeRespondPayload>({
    kind: 'before',
    phase: 'after',
    veto: true,
    mutable: ['messages'],
  }),
  'events.onPublish': defineHook<EventsOnPublishPayload>({
    kind: 'before',
    veto: true,
    mutable: ['item', 'event', 'sessionId', 'stream', 'pluginId'],
  }),
  'agent.beforeLaunch': defineHook<AgentBeforeLaunchPayload>({ kind: 'before' }),
  'agent.beforePrompt': defineHook<AgentBeforePromptPayload>({ kind: 'before', mutable: ['text'] }),
  'coord.beforeSpawn': defineHook<CoordBeforeSpawnPayload>({ kind: 'before' }),
  'coord.afterSpawn': defineHook<{ participant: CoordParticipantDto }>({ kind: 'after' }),
  'coord.beforeDispatch': defineHook<CoordBeforeDispatchPayload>({ kind: 'before', mutable: ['brief'] }),
  'coord.beforeWake': defineHook<CoordBeforeWakePayload>({ kind: 'before', mutable: ['text'] }),
  'coord.beforeSettle': defineHook<CoordBeforeSettlePayload>({
    kind: 'before',
    veto: false,
    mutable: ['summary'],
  }),
  'coord.beforeMessage': defineHook<CoordBeforeMessagePayload>({ kind: 'before' }),
  'coord.afterMessage': defineHook<{ message: CoordMessageDto }>({ kind: 'after' }),
  'coord.beforeIntegrate': defineHook<CoordBeforeIntegratePayload>({ kind: 'before' }),
  'coord.afterIntegrate': defineHook<CoordAfterIntegratePayload>({ kind: 'after' }),
  'coord.onSettled': defineHook<{
    participant: CoordParticipantDto;
    source: 'explicit_cli' | 'implicit_turn_end' | 'error' | 'timeout' | 'cancel';
  }>({ kind: 'notify' }),
  'coord.beforeCancel': defineHook<CoordBeforeCancelPayload>({ kind: 'before' }),
  'coord.afterCancel': defineHook<{ participant: CoordParticipantDto; reason?: string }>({
    kind: 'after',
  }),
  'coord.beforeEscalate': defineHook<CoordBeforeEscalatePayload>({ kind: 'before' }),
  'coord.beforeRunCreate': defineHook<CoordBeforeRunCreatePayload>({ kind: 'before' }),
  'coord.afterRunCreate': defineHook<{ run: CoordRunDto }>({ kind: 'after' }),
  'coord.onRunClosed': defineHook<{ run: CoordRunDto }>({ kind: 'notify' }),
  'delegation.created': defineHook<{ delegation: DelegationDto }>({ kind: 'notify' }),
  'delegation.settled': defineHook<{ delegation: DelegationDto }>({ kind: 'notify' }),
  'coord.beforeStateWrite': defineHook<CoordBeforeStateWritePayload>({ kind: 'before' }),
  'coord.afterStateWrite': defineHook<{ entry: CoordStateEntryDto }>({ kind: 'after' }),
  'coord.beforeStateDelete': defineHook<CoordBeforeStateDeletePayload>({ kind: 'before' }),
  'coord.afterStateDelete': defineHook<{
    rootId: string;
    key: string;
    deleted: boolean;
  }>({ kind: 'after' }),
  'coord.beforeCatalogUpsert': defineHook<CoordBeforeCatalogUpsertPayload>({ kind: 'before' }),
  'coord.afterCatalogUpsert': defineHook<{ entry: CoordCatalogEntryPayload }>({ kind: 'after' }),
  'coord.beforeCatalogRemove': defineHook<CoordBeforeCatalogRemovePayload>({ kind: 'before' }),
  'coord.afterCatalogRemove': defineHook<{ id: string; removed: boolean }>({ kind: 'after' }),
  'coord.beforeRecipeCompile': defineHook<CoordBeforeRecipeCompilePayload>({
    kind: 'before',
    mutable: ['recipeId'],
  }),
  'coord.beforeRecipeUpsert': defineHook<CoordBeforeRecipeUpsertPayload>({
    kind: 'before',
    mutable: ['body'],
  }),
  'coord.afterRecipeUpsert': defineHook<CoordAfterRecipeUpsertPayload>({ kind: 'after' }),
  'coord.beforeRecipeRemove': defineHook<CoordBeforeRecipeRemovePayload>({ kind: 'before' }),
  'coord.afterRecipeRemove': defineHook<CoordAfterRecipeRemovePayload>({ kind: 'after' }),
  'agentTools.beforeExecute': defineHook<AgentToolsBeforeExecutePayload>({
    kind: 'before',
    mutable: ['args'],
  }),
  'agentTools.afterExecute': defineHook<AgentToolsAfterExecutePayload>({
    kind: 'after',
    mutable: ['result'],
  }),
} as const satisfies Record<string, HookSpec<object>>;
export type BuiltinHookName = keyof typeof HOOK_SPECS;
export type PluginHookName = `plugin.${string}`;
/** Built-in declarative hooks plus the open plugin-owned namespace. */
export type HookName = BuiltinHookName | PluginHookName;
type PayloadOf<S> = S extends HookSpec<infer P> ? P : never;
/** Strongly-typed payload map derived from `HOOK_SPECS` (plugin hooks fall back to `unknown`). */
export type HookPayloadMap = {
  [K in BuiltinHookName]: PayloadOf<(typeof HOOK_SPECS)[K]>;
};
export type HookPayloadFor<K extends HookName> = K extends BuiltinHookName ? HookPayloadMap[K] : unknown;
