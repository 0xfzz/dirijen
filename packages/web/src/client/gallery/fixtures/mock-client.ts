/**
 * Complete in-memory WireClient and EventHub implementations for the gallery.
 */
import type {
  PluginAgentToolPluginDto,
  PluginBootstrapResponse,
  PluginInstallPreview,
  PluginSnapshot,
} from '@dirijen/web-sdk';
import type {
  BootstrapResponse,
  CoordinationRecipeDto,
  EventStream,
  UpsertCoordinationRecipeRequest,
  WireClient,
} from '@dirijen/web-sdk/client';
import type { EventHub, EventHubStatus } from '../../hooks/event-hub.ts';
import {
  adapterInfo,
  betaAdapterInfo,
  CREATED_AT,
  GALLERY_ADAPTER_INFO,
  GALLERY_ADAPTERS,
  GALLERY_CWD,
  GALLERY_FILE_ENTRIES,
  GALLERY_GIT_CONTEXT,
  GALLERY_MANAGED_ADAPTER,
  GALLERY_MESSAGES,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
  GALLERY_SESSIONS,
  GALLERY_WORKSPACE,
  GALLERY_WORKSPACES,
} from './data.ts';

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

export const GALLERY_AGENT_TOOL_PLUGINS: readonly PluginAgentToolPluginDto[] = [
  {
    id: 'example-home-camera',
    displayName: 'Example Home Camera',
    description: 'Inspect and control synthetic home cameras for the gallery.',
    summary: 'Home camera tools',
    toolNames: ['status', 'pause', 'resume'],
    tools: [
      { name: 'status', description: 'Read the current camera status', readOnly: true },
      { name: 'pause', description: 'Pause synthetic recording', readOnly: false },
      { name: 'resume', description: 'Resume synthetic recording', readOnly: false },
    ],
    readOnly: false,
    destructive: false,
    hasGuide: true,
    stateScopes: ['global', 'session'],
  },
  {
    id: 'gallery-board',
    displayName: 'Gallery Board',
    description: 'Read-only kanban board summary plugin.',
    summary: 'Board read tools',
    toolNames: ['board_get'],
    tools: [{ name: 'board_get', description: 'Read the board snapshot', readOnly: true }],
    readOnly: true,
    destructive: false,
    hasGuide: false,
  },
];

export const GALLERY_RECIPES: readonly CoordinationRecipeDto[] = [
  {
    id: 'council',
    name: 'Council',
    description: 'Run a multi-perspective round table with independent peers.',
    source: 'builtin',
    version: '1',
    phases: ['setup', 'spawning', 'rounds', 'synthesis', 'closed'],
    initialPhase: 'setup',
    skillName: 'dirijen-recipe-council',
    skillDigest: 'a'.repeat(64),
    viewerKind: 'default',
    body: 'Coordinate peers for {{run_id}} with role {{role}}.',
    references: [],
    editable: false,
  },
  {
    id: 'security-audit',
    name: 'Security Audit',
    description: 'Audit the change set for security regressions and risky migrations.',
    source: 'user',
    version: '2',
    phases: ['scoping', 'checks', 'closed'],
    initialPhase: 'scoping',
    skillName: 'dirijen-recipe-security-audit',
    skillDigest: 'b'.repeat(64),
    viewerKind: 'default',
    body: 'Audit {{run_id}} in {{root_id}} and report findings per phase.',
    references: [{ path: 'references/checklist.md', content: 'Checklist for {{root_id}}.' }],
    editable: true,
    defaultMaxCostTier: 'standard',
  },
  {
    id: 'repo-review',
    name: 'Repo Review',
    description: 'Workspace-controlled review playbook checked into this repository.',
    source: 'workspace',
    version: '1',
    phases: ['planning', 'running', 'closed'],
    initialPhase: 'planning',
    skillName: 'dirijen-recipe-repo-review',
    skillDigest: 'c'.repeat(64),
    viewerKind: 'default',
    body: 'Review {{cwd}} for {{run_id}}.',
    references: [],
    editable: true,
    defaultMaxCostTier: 'standard',
  },
];

const GALLERY_PLUGIN_PREVIEW: PluginInstallPreview = {
  id: 'sample-plugin',
  displayName: 'Sample',
  version: '0.1.0',
  capabilities: [],
  requires: [],
  settingsSchema: null,
  sourcePath: '/workspace/plugins/sample',
};

function gallerySystemBootstrap(): Promise<BootstrapResponse> {
  return Promise.resolve({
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
  });
}

function galleryPluginBootstrap(opts: { safeMode?: boolean } = {}): Promise<PluginBootstrapResponse> {
  return Promise.resolve({ plugins: [], safeMode: opts.safeMode === true });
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

  const recipes = new Map<string, CoordinationRecipeDto>(
    GALLERY_RECIPES.map((recipe) => [recipe.id, recipe]),
  );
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
    coordinationRecipes: async () => ({ recipes: [...recipes.values()] }),
    coordinationRecipe: async (id: string) => ({ recipe: recipes.get(id) ?? null }),
    upsertCoordinationRecipe: async (id: string, body: UpsertCoordinationRecipeRequest) => {
      const recipe: CoordinationRecipeDto = {
        id,
        name: body.name,
        description: body.description,
        source: body.scope === 'workspace' ? 'workspace' : 'user',
        version: body.version ?? '1',
        phases: [...body.phases],
        initialPhase: body.initialPhase ?? body.phases[0] ?? 'closed',
        skillName: `dirijen-recipe-${id}`,
        skillDigest: 'd'.repeat(64),
        viewerKind: body.viewerKind ?? 'default',
        body: body.body,
        references: [...(body.references ?? [])],
        ...(body.recipeData !== undefined ? { recipeData: body.recipeData } : {}),
        ...(body.defaultMaxCostTier !== undefined ? { defaultMaxCostTier: body.defaultMaxCostTier } : {}),
        editable: true,
      };
      recipes.set(id, recipe);
      return { recipe };
    },
    removeCoordinationRecipe: async (id: string) => ({ removed: recipes.delete(id) }),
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
    adoptCoordinationRun: async () => {
      throw new Error('Not supported in gallery');
    },
    coordinationStateList: async () => ({ entries: [] }),
    coordinationStateGet: async () => ({ entry: null }),
    coordinationStatePut: async () => {
      throw new Error('Not supported in gallery');
    },
    coordinationStateDelete: async () => ({ deleted: false }),
    createDelegation: async () => {
      throw new Error('Not supported in gallery');
    },
    delegations: async () => ({ delegations: [] }),
    cancelDelegation: async () => {
      throw new Error('Not supported in gallery');
    },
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
    adapter: async () => GALLERY_ADAPTER_INFO,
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
    bootstrap: gallerySystemBootstrap,
    systemBootstrap: gallerySystemBootstrap,
    pluginBootstrap: galleryPluginBootstrap,
    openUiConfig: async () => ({ enabled: galleryOpenUiEnabled }),
    setOpenUiConfig: async (body) => {
      galleryOpenUiEnabled = body.enabled;
      return { enabled: galleryOpenUiEnabled };
    },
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
    agentToolsPlugins: async () => ({ plugins: GALLERY_AGENT_TOOL_PLUGINS }),
  };

  return client;
}

let galleryOpenUiEnabled = false;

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
