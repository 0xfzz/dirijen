/**
 * Deterministic, zero-network fixtures for the component gallery.
 *
 * Everything here is synthetic and neutral (`/workspace/...`, `example.com`)
 * so the gallery never exposes local machine paths from AGENTS.md §1. The same
 * mock client is injected behind `AppProvider`, `PaneActionsProvider` and
 * `SidebarActionsProvider`, letting the gallery mount production components
 * instead of maintaining copy-pasted mock markup.
 */
import type {
  AdapterSummary,
  AttentionRequest,
  DecoratedAdapterInfo,
  ManagedAdapterSnapshot,
  Message,
  PluginBootstrapResponse,
  PluginInstallPreview,
  PluginSnapshot,
  Session,
  SessionDirEntry,
  SessionGitContext,
  Workspace,
} from '@dirijen/web-sdk';
import type {
  BootstrapResponse,
  CatalogProfileDto,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  EventStream,
  WireClient,
} from '@dirijen/web-sdk/client';
import type { EventHub, EventHubStatus } from '../hooks/event-hub.ts';

export const GALLERY_SESSION_ID = 'ses_gallery_main';
export const GALLERY_WORKSPACE_ID = 'ws_gallery';
export const GALLERY_CWD = '/workspace/dirijen';

const CREATED_AT = 1_700_000_000_000;

const adapterInfo: DecoratedAdapterInfo = {
  id: 'alpha',
  name: 'Alpha',
  description: 'Neutral sample harness rendered in the gallery.',
  tier: 'T1',
  source: 'user',
  capabilities: {
    streaming: true,
    resume: true,
    mcp: true,
    images: true,
    selectModel: true,
    commands: true,
    fork: true,
    modes: true,
    cancel: true,
    structuredOutput: true,
    effort: true,
    compact: true,
    rollback: true,
    config: true,
  },
  auth: {
    allowed: ['api-key'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },
  attention: {
    structured: true,
    kinds: ['permission', 'question'],
    outcomes: ['selected', 'answers'],
    persistence: 'session',
    policyBinding: true,
    policyIntercept: true,
  },
  models: { selectable: true, listable: true },
  quota: { reportable: true },
  session: { longLived: true, importable: true, history: true },
  permissions: {
    modes: [
      { id: 'ask', name: 'Ask' },
      { id: 'allow-all', name: 'Allow all' },
      { id: 'readonly', name: 'Read only' },
    ],
  },
  effort: {
    levels: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
    ],
  },
  probe: null,
  iconUrls: null,
};

const betaAdapterInfo: DecoratedAdapterInfo = {
  ...adapterInfo,
  id: 'beta',
  name: 'Beta',
  models: { selectable: false, listable: true },
};

export const GALLERY_ADAPTERS: readonly AdapterSummary[] = [adapterInfo, betaAdapterInfo];

export const GALLERY_ADAPTER_INFO = adapterInfo;

export const GALLERY_WORKSPACE: Workspace = {
  id: GALLERY_WORKSPACE_ID,
  name: 'Design System',
  createdAt: CREATED_AT,
};

export const GALLERY_WORKSPACES: readonly Workspace[] = [
  GALLERY_WORKSPACE,
  { id: 'ws_gallery_docs', name: 'Documentation', createdAt: CREATED_AT + 1 },
];

function session({
  id,
  state,
  title,
  ...overrides
}: Partial<Session> & Pick<Session, 'id' | 'state' | 'title'>): Session {
  // Exact-optional fixtures: an explicit `undefined` override must omit the
  // key, not set it (Session's optional props do not admit undefined).
  const definedOverrides: Partial<Session> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (definedOverrides as Record<string, unknown>)[key] = value;
  }
  const { id: _id, state: _state, title: _title, ...restOverrides } = definedOverrides;
  return {
    id,
    adapterId: 'alpha',
    parentSessionId: null,
    cwd: GALLERY_CWD,
    title: title ?? id,
    state,
    nativeId: `native_${id}`,
    forkFrom: null,
    commands: [
      { name: 'review', description: 'Review the current diff' },
      { name: 'test', description: 'Run the test suite' },
    ],
    model: 'alpha-model-1',
    activeModel: 'alpha-model-1',
    permissionMode: 'ask',
    availableModes: adapterInfo.permissions.modes,
    modeCurrent: 'ask',
    availableEfforts: adapterInfo.effort.levels,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT + 60_000,
    lastSeq: 12,
    pendingAttention: [],
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    workspaceId: GALLERY_WORKSPACE_ID,
    seen: true,
    ...restOverrides,
  };
}

export const GALLERY_SESSIONS: readonly Session[] = [
  session({ id: GALLERY_SESSION_ID, state: 'idle', title: 'Refactor gallery views' }),
  session({ id: 'ses_gallery_working', state: 'working', title: 'Polish composer controls' }),
  session({
    id: 'ses_gallery_blocked',
    state: 'blocked',
    title: 'Waiting on approval',
    pendingAttention: ['att_gallery_permission'],
  }),
  session({ id: 'ses_gallery_done', state: 'done', title: 'Audit keyboard hitboxes' }),
];

export const GALLERY_SESSION = GALLERY_SESSIONS[0] as Session;

export const GALLERY_GIT_CONTEXT: SessionGitContext = {
  cwd: GALLERY_CWD,
  isGitRepo: true,
  repoRoot: '/workspace/dirijen',
  relativeSubdir: '',
  branch: 'main',
  headShortSha: 'd9d6391',
  upstream: 'origin/main',
  ahead: 2,
  behind: 0,
  changedCount: 8,
  isLinkedWorktree: false,
};

export const GALLERY_MESSAGES: readonly Message[] = [
  {
    id: 'msg_gallery_user',
    sessionId: GALLERY_SESSION_ID,
    seq: 1,
    at: CREATED_AT,
    role: 'user',
    blocks: [{ type: 'text', text: 'Audit the gallery for reusable workspace components.' }],
  },
  {
    id: 'msg_gallery_assistant',
    sessionId: GALLERY_SESSION_ID,
    seq: 2,
    at: CREATED_AT + 1_000,
    role: 'assistant',
    model: 'alpha-model-1',
    blocks: [
      {
        type: 'text',
        text: 'Mounting the real production components behind a deterministic client avoids gallery drift.',
      },
      { type: 'usage', contextTokens: 8_400, contextWindow: 10_000, inputTokens: 400, outputTokens: 220 },
    ],
  },
];

export const GALLERY_ATTENTION_REQUESTS: readonly AttentionRequest[] = [
  {
    id: 'att_gallery_permission',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'permission',
    title: 'Run the test suite?',
    detail: 'Runs the full test suite before continuing.',
    meta: { command: 'bun run test', tool: 'bash' },
    canDefer: false,
    options: [
      { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
      { id: 'allow_session', label: 'Allow session', kind: 'allow_session' },
      { id: 'deny', label: 'Deny', kind: 'reject_once' },
    ],
    createdAt: CREATED_AT,
  },
  {
    id: 'att_gallery_question',
    sessionId: GALLERY_SESSION_ID,
    generation: 1,
    kind: 'question',
    title: 'Choose a preset',
    canDefer: true,
    questions: [
      {
        id: 'preset',
        header: 'Design system',
        prompt: 'Which component preset should the workspace use?',
        options: [
          { id: 'compact', label: 'Compact', detail: 'Dense desktop rhythm' },
          { id: 'comfortable', label: 'Comfortable', detail: 'Roomier touch targets' },
        ],
      },
    ],
    createdAt: CREATED_AT + 1,
  },
];

export const GALLERY_FILE_ENTRIES: readonly SessionDirEntry[] = [
  { name: 'src', path: 'src', kind: 'directory' },
  { name: 'tests', path: 'tests', kind: 'directory' },
  {
    name: 'index.ts',
    path: 'src/index.ts',
    kind: 'file',
    fileKind: 'text',
    size: 1_240,
    mtimeMs: CREATED_AT,
  },
  {
    name: 'README.md',
    path: 'README.md',
    kind: 'file',
    fileKind: 'markdown',
    size: 820,
    mtimeMs: CREATED_AT,
  },
  { name: 'notes.txt', path: 'notes.txt', kind: 'symlink' },
];

export const GALLERY_MANAGED_ADAPTER: ManagedAdapterSnapshot = {
  id: 'alpha',
  displayName: 'Alpha Harness',
  description: 'Neutral sample harness rendered through the managed catalog.',
  version: '1.0.0',
  contractVersion: 2,
  source: 'workspace',
  sourcePath: '/workspace/dirijen/adapters/alpha',
  enabled: true,
  status: 'active',
  error: null,
  iconUrls: null,
  settings: { binary: 'alpha-agent', extraArgs: ['--verbose'] },
  settingsSchema: {
    type: 'object',
    properties: {
      binary: { type: 'string', title: 'Executable path' },
      extraArgs: { type: 'array', items: { type: 'string' }, title: 'Additional CLI arguments' },
    },
    additionalProperties: false,
  },
  adapterInfo,
  probe: {
    installed: true,
    binary: 'alpha-agent',
    version: '1.0.0',
    auth: { state: 'authenticated', mode: 'api-key' },
  },
};

const GALLERY_PLUGIN_SNAPSHOT: PluginSnapshot = {
  id: 'sample-plugin',
  displayName: 'Sample',
  version: '0.1.0',
  sourceType: 'user',
  sourcePath: '/workspace/plugins/sample',
  layer: 'user',
  priority: 0,
  loadOrder: 1,
  enabled: true,
  status: 'active',
  lastError: null,
  capabilities: [],
  requires: [],
  after: [],
  before: [],
  settingsSchema: undefined,
  settings: {},
  grantedCaps: [],
};

const GALLERY_PLUGIN_PREVIEW: PluginInstallPreview = {
  id: 'sample-plugin',
  displayName: 'Sample',
  version: '0.1.0',
  capabilities: [],
  requires: [],
  settingsSchema: null,
  sourcePath: '/workspace/plugins/sample',
};

/**
 * Overloaded `bootstrap` for the gallery mock: no-arg returns the shell boot
 * snapshot (`GET /api/bootstrap`), options return the plugin bootstrap —
 * mirroring the aggregate `WireClient` dispatch.
 */
async function galleryBootstrap(): Promise<BootstrapResponse>;
async function galleryBootstrap(opts: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
async function galleryBootstrap(opts?: {
  safeMode?: boolean;
}): Promise<BootstrapResponse | PluginBootstrapResponse> {
  if (opts === undefined) {
    return {
      info: {
        name: '@dirijen/web',
        version: '0.0.0-gallery',
        contractVersion: 2,
        startedAt: CREATED_AT,
        cwd: GALLERY_CWD,
        turnTimeoutMs: 0,
        adapters: [],
      },
      sessions: [],
      workspaces: [],
      panes: [],
    };
  }
  return { plugins: [], safeMode: false };
}

/** A complete, in-memory implementation of the `WireClient` interface for the gallery. */
export function createGalleryMockClient(): WireClient {
  const listing = (path: string) => ({
    kind: 'directory' as const,
    path,
    entries: GALLERY_FILE_ENTRIES.map((entry) => (path === '' ? { ...entry, path: entry.name } : entry)),
    truncated: false,
    total: GALLERY_FILE_ENTRIES.length,
  });

  const noopStream = (): EventStream => ({
    close: () => {},
    lastSeq: 0,
    closed: false,
  });

  const client: WireClient = {
    baseUrl: '/gallery',
    coordinationCatalog: async () => ({ entries: [] }),
    coordinationCatalogGet: async () => ({ entry: null, profile: null }),
    coordinationCatalogRecommend: async () => ({ recommendations: [] }),
    discoverCoordinationCatalog: async () => ({ adapters: [] }),
    upsertCoordinationCatalog: async () => {
      throw new Error('Not supported in gallery');
    },
    removeCoordinationCatalog: async () => ({ removed: false }),
    coordinationRuns: async () => ({ runs: [] }),
    createCoordinationRun: async () => {
      throw new Error('Not supported in gallery');
    },
    getCoordinationRun: async (rootId: string) => ({
      sessionId: null,
      rootId,
      selfParticipant: null,
      participants: [],
      messages: [],
      stateEntries: [],
      events: [],
      headSeq: 0,
      truncated: false,
      pendingAnswerCount: 0,
    }),
    updateCoordinationRun: async () => {
      throw new Error('Not supported in gallery');
    },
    closeCoordinationRun: async () => {
      throw new Error('Not supported in gallery');
    },
    coordinationStateList: async () => ({ entries: [] }),
    coordinationStateGet: async () => ({ entry: null }),
    coordinationStatePut: async () => {
      throw new Error('Not supported in gallery');
    },
    coordinationStateDelete: async () => ({ deleted: false }),
    coordinationParticipants: async () => ({ participants: [] }),
    coordinationParticipant: async (id: string) => {
      throw new Error(`Not supported in gallery: ${id}`);
    },
    coordinationParticipantDiff: async () => ({
      worktreePath: '/workspace',
      branch: 'main',
      baseCommit: '000000',
      stat: '',
      patch: '',
      untracked: [],
    }),
    coordinationRun: async (sessionId: string) => ({
      sessionId,
      rootId: null,
      selfParticipant: null,
      participants: [],
      messages: [],
      stateEntries: [],
      events: [],
      headSeq: 0,
      truncated: false,
      pendingAnswerCount: 0,
    }),
    cancelCoordinationParticipant: async () => ({ participant: null }),
    integrateCoordinationParticipant: async () => ({ status: 'integrated' }),
    coordinationMessages: async () => ({ messages: [] }),
    coordinationJournal: async () => ({ headSeq: 0, events: [], truncated: false }),
    appendCoordinationRecipeEvent: async () => {
      throw new Error('Not supported in gallery');
    },
    replyCoordinationMessage: async (id: string, body: { answer?: string }) => ({
      message: {
        id: `reply_${id}`,
        seq: 2,
        from: 'agent:p_root',
        to: 'agent:p_gallery',
        kind: 'answer',
        status: 'answered',
        body: body.answer ?? '',
        ...(body.answer !== undefined ? { answer: body.answer } : {}),
        createdAt: 0,
        resolvedAt: 0,
      },
    }),
    sendCoordinationMessage: async () => ({
      message: {
        id: 'msg_gallery',
        seq: 1,
        from: 'agent:p_gallery',
        to: 'agent:p_root',
        kind: 'instruction',
        status: 'pending',
        body: '',
        createdAt: 0,
        resolvedAt: null,
      },
    }),
    authStatus: async () => ({ authEnabled: false, authenticated: true }),
    login: async () => ({
      accessToken: 'gallery-token',
      expiresAt: CREATED_AT + 3_600_000,
      expiresInSeconds: 3600,
    }),
    refreshSession: async () => true,
    logout: async () => {},
    health: async () => ({ ok: true, version: 'gallery', startedAt: CREATED_AT, uptimeMs: 0 }),
    info: async () => ({
      name: 'gallery',
      version: 'gallery',
      contractVersion: 2,
      startedAt: CREATED_AT,
      cwd: GALLERY_CWD,
      turnTimeoutMs: 60_000,
      adapters: [...GALLERY_ADAPTERS],
    }),
    fsDirs: async (path = GALLERY_CWD) => ({
      path,
      parent: '/workspace',
      home: '/home/user',
      entries: GALLERY_WORKSPACES.map((workspace) => ({
        name: workspace.name,
        path: `/workspace/${workspace.id}`,
        isGitRepo: true,
        isWorktree: false,
      })),
    }),
    fsMkdir: async () => ({
      path: GALLERY_CWD,
      parent: '/workspace',
      home: '/home/user',
      entries: [],
    }),
    fsFiles: async (opts: { cwd: string; workspaceId?: string; q?: string; limit?: number }) => ({
      root: opts.cwd,
      query: opts.q ?? '',
      files: GALLERY_FILE_ENTRIES.filter((entry) => entry.kind === 'file').map((entry) => ({
        name: entry.name,
        relPath: entry.path,
        mentionPath: entry.path,
        fullPath: `${opts.cwd}/${entry.path}`,
      })),
      truncated: false,
    }),
    adapters: async () => [adapterInfo, betaAdapterInfo],
    adapter: async () => adapterInfo,
    adapterModels: async () => [],
    adapterQuota: async () => [],
    adapterNative: async () => [],
    adapterLogin: async () => ({ ok: true, detail: 'Signed in' }),
    managedAdapters: async () => ({ adapters: [GALLERY_MANAGED_ADAPTER] }),
    previewAdapter: async (body) => ({
      id: 'preview-harness',
      displayName: 'Preview Harness',
      version: '0.1.0',
      contractVersion: 2,
      tier: 'T1',
      capabilities: adapterInfo.capabilities,
      probe: GALLERY_MANAGED_ADAPTER.probe,
      settingsSchema: GALLERY_MANAGED_ADAPTER.settingsSchema,
      source: body.source,
    }),
    installAdapter: async () => ({
      adapter: GALLERY_MANAGED_ADAPTER,
      preview: null,
      restartRequired: false,
    }),
    enableAdapter: async () => ({ adapter: GALLERY_MANAGED_ADAPTER, restartRequired: false }),
    disableAdapter: async () => ({
      adapter: { ...GALLERY_MANAGED_ADAPTER, enabled: false, status: 'disabled' },
      restartRequired: false,
    }),
    reloadAdapter: async () => ({ adapter: GALLERY_MANAGED_ADAPTER, restartRequired: false }),
    probeAdapter: async () => ({ adapter: GALLERY_MANAGED_ADAPTER, restartRequired: false }),
    updateAdapterSettings: async (_id, settings) => ({
      adapter: { ...GALLERY_MANAGED_ADAPTER, settings },
      restartRequired: false,
    }),
    uninstallAdapter: async () => ({ removed: true }),
    workspaces: async () => [...GALLERY_WORKSPACES],
    workspace: async (id: string) => GALLERY_WORKSPACES.find((entry) => entry.id === id) ?? GALLERY_WORKSPACE,
    createWorkspace: async (body: { name: string }) => ({
      id: 'ws_gallery_new',
      name: body.name,
      createdAt: CREATED_AT,
    }),
    updateWorkspace: async (id: string, body: { name?: string }) => ({
      id,
      name: body.name ?? 'Design System',
      createdAt: CREATED_AT,
    }),
    deleteWorkspace: async () => {},
    createWorktree: async () => ({
      workspace: GALLERY_WORKSPACE,
      subworkspace: {
        name: 'gallery-worktree',
        cwd: `${GALLERY_CWD}/.worktrees/gallery`,
        kind: 'worktree',
        branch: 'feat/gallery',
      },
    }),
    deleteWorktree: async () => GALLERY_WORKSPACE,
    panes: async () => [],
    pane: async (id: string) => ({
      id,
      name: 'Gallery grid',
      sessionIds: [GALLERY_SESSION_ID],
      createdAt: CREATED_AT,
    }),
    createPane: async () => ({
      id: 'pane_gallery',
      name: 'Gallery grid',
      sessionIds: [GALLERY_SESSION_ID],
      createdAt: CREATED_AT,
    }),
    updatePane: async () => ({
      id: 'pane_gallery',
      name: 'Gallery grid',
      sessionIds: [GALLERY_SESSION_ID],
      createdAt: CREATED_AT,
    }),
    deletePane: async () => {},
    uploadAttachment: async (file: Blob, opts: { name?: string; mediaType?: string } = {}) => ({
      id: 'att_gallery_upload',
      name: opts.name ?? 'diagram.svg',
      mediaType: opts.mediaType ?? (file.type || 'application/octet-stream'),
      size: file.size,
      uri: '/gallery/attachment',
      previewUrl: '/gallery/attachment',
    }),
    deleteAttachment: async () => {},
    attachmentUrl: (path: string) => path,
    sessions: async () => [...GALLERY_SESSIONS],
    session: async (id: string) => GALLERY_SESSIONS.find((entry) => entry.id === id) ?? GALLERY_SESSION,
    createSession: async () => GALLERY_SESSION,
    deleteSession: async () => {},
    resumeLatest: async () => GALLERY_SESSION,
    closeSession: async () => {},
    setModel: async () => GALLERY_SESSION,
    setMode: async () => GALLERY_SESSION,
    setEffort: async () => GALLERY_SESSION,
    setConfig: async () => GALLERY_SESSION,
    commands: async () => [...(GALLERY_SESSION.commands ?? [])],
    mcpServers: async () => [],
    prepareSession: async () => GALLERY_SESSION,
    fork: async () => GALLERY_SESSION,
    compact: async () => ({ status: 'completed' }),
    rollback: async () => {},
    rename: async () => GALLERY_SESSION,
    archive: async () => GALLERY_SESSION,
    setWorkspace: async () => GALLERY_SESSION,
    shell: async () => {},
    stopTask: async () => {},
    seen: async () => GALLERY_SESSION,
    interrupt: async () => {},
    steer: async () => {},
    resume: async () => GALLERY_SESSION,
    prompt: async () => ({ sessionId: GALLERY_SESSION_ID, accepted: true, state: 'working' }),
    messages: async () => [...GALLERY_MESSAGES],
    messagesSnapshot: async () => ({ messages: [...GALLERY_MESSAGES], seq: 12 }),
    nativeHistory: async () => ({ messages: [...GALLERY_MESSAGES], cursor: undefined }),
    view: async (id: string) => ({
      sessionId: id,
      view: 'brief' as const,
      source: 'dirijen-log' as const,
      projectionHeadSeq: 0,
      markdown: '',
      lines: [],
      pointers: [],
      totalLines: 0,
      tokens: 0,
      truncated: false,
    }),
    recallPreview: async () => ({ query: '', candidates: [], totalTokens: 0 }),
    recallConfig: async () => ({}),
    updateRecallConfig: async (body) => body,
    rebuildRecallIndex: async () => ({ sessions: 1, chunks: 0 }),
    resolvePointer: async () => ({
      sessionId: GALLERY_SESSION_ID,
      source: 'dirijen-log' as const,
      projectionHeadSeq: 0,
      currentHeadSeq: 0,
      startLine: 1,
      endLine: 1,
      lines: [],
      markdown: '',
      stale: false,
      truncated: false,
    }),
    resumeNative: async () => GALLERY_SESSION,
    exportSession: async () => 'gallery export',
    getDraft: async (sessionId: string) => ({ sessionId, text: '', references: [], updatedAt: CREATED_AT }),
    saveDraft: async (sessionId: string, body: { text?: string }) => ({
      sessionId,
      text: body.text ?? '',
      references: [],
      updatedAt: CREATED_AT,
    }),
    deleteDraft: async () => {},
    promptHistory: async () => [],
    sessionFilesList: async (_id: string, opts: { path?: string; hidden?: boolean } = {}) =>
      listing(opts.path ?? ''),
    sessionFileRead: async (_id: string, path: string) => ({
      kind: 'text' as const,
      path,
      fileKind: 'text' as const,
      text: 'export const gallery = true;\n',
      size: 28,
      mtimeMs: CREATED_AT,
      truncated: false,
      binary: false,
    }),
    sessionFilesSearch: async (_id: string, q: string) => ({
      kind: 'search' as const,
      query: q,
      matches: GALLERY_FILE_ENTRIES.filter((entry) => entry.name.includes(q)).map((entry) => ({
        path: entry.path,
        name: entry.name,
      })),
      truncated: false,
    }),
    sessionFileDownloadUrl: (_id: string, path: string) => `/gallery/${path}`,
    adapterCommands: async () => [...(GALLERY_SESSION.commands ?? [])],
    adapterMcpServers: async () => [],
    adapterIntegrations: async () => ({ integrations: [], adapters: [] }),
    installAdapterIntegrations: async () => ({ results: [] }),
    gitContext: async () => GALLERY_GIT_CONTEXT,
    gitHistory: async () => ({
      state: 'ok' as const,
      commits: [
        {
          sha: 'd9d6391',
          shortSha: 'd9d6391',
          subject: 'Polish gallery',
          author: 'user@example.com',
          date: '2026-01-01',
        },
      ],
    }),
    gitStatus: async () => ({ state: 'ok' as const, files: [], omittedFiles: 0 }),
    gitPatch: async () => ({ state: 'ok' as const, patches: '', fragments: [] }),
    gitBlob: async () => ({ state: 'ok' as const, text: '', truncated: false }),
    attention: async () => [],
    answerAttention: async (requestId) => ({
      acceptance: 'accepted',
      requestId,
      sessionId: GALLERY_SESSION_ID,
    }),
    policyExplain: async () => ({ action: 'allow_once', rule: null, reason: 'Gallery preview' }),
    addPolicy: async () => {},
    loadPolicy: async () => {},
    logs: async () => ({ entries: [], lastId: 0 }),
    logStream: () => noopStream(),
    events: () => noopStream(),
    list: async () => ({ plugins: [], safeMode: false }),
    bootstrap: galleryBootstrap,
    enable: async () => ({ plugin: GALLERY_PLUGIN_SNAPSHOT, restartRequired: false }),
    disable: async () => ({
      plugin: { ...GALLERY_PLUGIN_SNAPSHOT, enabled: false, status: 'disabled' },
      restartRequired: false,
    }),
    reorder: async () => ({ plugins: [] }),
    saveSettings: async () => ({ plugin: GALLERY_PLUGIN_SNAPSHOT }),
    previewInstall: async () => ({
      plugin: GALLERY_PLUGIN_PREVIEW,
      preview: true,
      restartRequired: false,
    }),
    install: async () => ({ plugin: GALLERY_PLUGIN_SNAPSHOT, restartRequired: false }),
    uninstall: async () => {},
  };

  return client;
}

/** No-op event hub: gallery components subscribe safely but receive no live traffic. */
export function createGalleryEventHub(): EventHub {
  const listeners = new Set<(item: never) => void>();
  const statusListeners = new Set<() => void>();
  const status: EventHubStatus = { connected: true, error: null, lastSeq: 0 };

  return {
    subscribe(listener) {
      listeners.add(listener as (item: never) => void);
      return () => listeners.delete(listener as (item: never) => void);
    },
    observeStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    status: () => status,
    recent: () => [],
    close() {
      listeners.clear();
      statusListeners.clear();
    },
  };
}

export const GALLERY_COORDINATION_CATALOG: readonly CatalogProfileDto[] = [
  {
    id: 'scout',
    title: 'Scout',
    adapterId: 'alpha',
    model: 'alpha-mini',
    costTier: 'economy',
    capabilities: ['explore', 'search'],
    goodFor: 'Fast codebase search and file triage',
    source: 'workspace',
    ready: true,
  },
  {
    id: 'implementer',
    title: 'Implementer',
    adapterId: 'alpha',
    model: 'alpha-pro',
    costTier: 'standard',
    capabilities: ['implement', 'tests'],
    goodFor: 'Feature implementation and test verification',
    source: 'user',
    ready: true,
  },
  {
    id: 'architect',
    title: 'Architect',
    adapterId: 'beta',
    model: 'beta-frontier',
    costTier: 'frontier',
    capabilities: ['design', 'review'],
    goodFor: 'Deep architectural review',
    source: 'db',
    ready: true,
  },
];

export const GALLERY_COORDINATION_PARTICIPANTS: readonly CoordParticipantDto[] = [
  {
    id: 'part_coord',
    address: 'agent:part_coord',
    rootId: 'part_coord',
    parentId: null,
    depth: 0,
    role: 'coordinator',
    name: 'Coordinator',
    sessionId: GALLERY_SESSION_ID,
    adapterId: 'alpha',
    model: 'alpha-pro',
    cwd: GALLERY_CWD,
    state: 'running',
    turnCount: 2,
    costTier: 'standard',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT + 12_000,
  },
  {
    id: 'part_impl',
    address: 'agent:part_impl',
    rootId: 'part_coord',
    parentId: 'part_coord',
    depth: 1,
    role: 'implementer',
    name: 'Implementer',
    profileId: 'implementer',
    sessionId: 'ses_gallery_impl',
    adapterId: 'alpha',
    model: 'alpha-pro',
    cwd: '/workspace/.dirijen/worktrees/impl',
    state: 'blocked',
    turnCount: 3,
    costTier: 'standard',
    workspace: {
      id: 'ws_impl',
      participantId: 'part_impl',
      rootCwd: GALLERY_CWD,
      worktreePath: '/workspace/.dirijen/worktrees/impl',
      branch: 'coord/impl',
      baseCommit: 'd9d6391a1234',
      createdAt: CREATED_AT + 2_000,
      integratedAt: null,
    },
    createdAt: CREATED_AT + 2_000,
    updatedAt: CREATED_AT + 15_000,
  },
  {
    id: 'part_scout',
    address: 'agent:part_scout',
    rootId: 'part_coord',
    parentId: 'part_coord',
    depth: 1,
    role: 'scout',
    name: 'Scout',
    profileId: 'scout',
    sessionId: 'ses_gallery_scout',
    adapterId: 'alpha',
    model: 'alpha-mini',
    cwd: GALLERY_CWD,
    state: 'completed',
    turnCount: 1,
    costTier: 'economy',
    report: {
      outcome: 'succeeded',
      summary: 'Mapped routes and test harnesses in packages/web.',
    },
    reportSource: 'explicit_cli',
    createdAt: CREATED_AT + 1_000,
    updatedAt: CREATED_AT + 9_000,
  },
];

export const GALLERY_COORDINATION_MESSAGES: readonly CoordMessageDto[] = [
  {
    id: 'cmsg_gallery_ask',
    rootId: 'part_coord',
    from: 'agent:part_impl',
    to: 'agent:part_coord',
    kind: 'question',
    status: 'pending',
    body: 'Should pagination cursors be opaque base64 strings or signed tokens?',
    options: ['Opaque', 'Signed'],
    seq: 3,
    createdAt: CREATED_AT + 14_000,
    resolvedAt: null,
  },
];

export const GALLERY_COORDINATION_EVENTS: readonly CoordJournalEventDto[] = [
  {
    seq: 1,
    rootId: 'part_coord',
    subjectId: 'part_impl',
    type: 'participant.spawned',
    data: { role: 'implementer', workspaceMode: 'isolated' },
    ts: CREATED_AT + 2_000,
  },
  {
    seq: 2,
    rootId: 'part_coord',
    subjectId: 'part_impl',
    type: 'participant.prompted',
    data: { turn: 1 },
    ts: CREATED_AT + 3_000,
  },
];
