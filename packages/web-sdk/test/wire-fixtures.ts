const adapter = {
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
};
const managed = {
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
  adapterInfo: adapter,
  probe: null,
};
const preview = {
  id: 'a1',
  displayName: 'A1',
  version: '1.0.0',
  contractVersion: 4,
  settingsSchema: null,
  source: '/p',
};
const plugin = {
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
  settingsSchema: undefined,
  settings: {},
  grantedCaps: [],
};
const pluginPreview = {
  id: 'p1',
  displayName: 'P1',
  version: '1.0.0',
  capabilities: [],
  requires: [],
  settingsSchema: null,
  sourcePath: '/p',
};
const session = {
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
};
const workspace = { id: 'w1', name: 'W', createdAt: 1 };
const pane = { id: 'p1', name: 'P', sessionIds: [], createdAt: 1 };
const coordProfile = {
  id: 'cp',
  title: 'CP',
  adapterId: 'a1',
  model: null,
  costTier: 'free',
  capabilities: [],
  goodFor: '',
  ready: true,
  source: 'db',
};
const coordRun = {
  id: 'r1',
  originSessionId: null,
  cwd: '/w',
  state: 'active',
  deadlineAt: null,
  createdAt: 1,
  updatedAt: 1,
};
const coordParticipant = {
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
};
const coordMessage = {
  id: 'm1',
  seq: 1,
  from: 'a',
  to: 'b',
  kind: 'notice',
  status: 'pending',
  body: '',
  createdAt: 1,
  resolvedAt: null,
};
const coordEvent = { seq: 1, type: 'test', data: {}, ts: 1 };
const coordSnapshot = {
  sessionId: null,
  rootId: null,
  selfParticipant: null,
  participants: [],
  messages: [],
  events: [],
  headSeq: 0,
  truncated: false,
  pendingAnswerCount: 0,
};
const coordDiff = { worktreePath: '/w', branch: 'b', baseCommit: 'abc', stat: '', patch: '', untracked: [] };
const coordState = { rootId: 'r1', key: 'k', value: null, version: 1, updatedBy: 'u', updatedAt: 1 };

export function fixtureFor(
  method: string,
  url: string,
  requestBody?: BodyInit | null,
): { body: unknown; status?: number } {
  const rawBody = typeof requestBody === 'string' ? requestBody : '';
  const full = url.replace(/^https?:\/\/[^/]+/, '');
  const path = full.split('?')[0] ?? full;
  if (path.includes('/api/adapters/integrations/install')) return { body: { results: [] } };
  if (path.includes('/api/adapters/integrations')) return { body: { integrations: [], adapters: [] } };
  if (path === '/api/adapters/install') {
    return rawBody.includes('"preview":true')
      ? { body: preview }
      : { body: { adapter: managed, preview: null, restartRequired: false } };
  }
  if (path === '/api/adapters/catalog') return { body: { adapters: [managed] } };
  if (path.startsWith('/api/adapters/') && path.endsWith('/login'))
    return { body: { ok: true, detail: 'ok' } };
  if (path.endsWith('/models')) return { body: [{ id: 'm1' }] };
  if (path.endsWith('/quota')) return { body: [] };
  if (path.endsWith('/native')) return { body: [{ nativeId: 'n1' }] };
  if (path.endsWith('/commands')) return { body: [] };
  if (path.endsWith('/mcp')) return { body: [] };
  if (path === '/api/adapters') return { body: [adapter] };
  if (path.startsWith('/api/adapters/') && method === 'DELETE') return { body: { removed: true } };
  if (path.startsWith('/api/adapters/') && /\/(enable|disable|reload|probe|settings)$/.test(path))
    return { body: { adapter: managed, restartRequired: false } };
  if (path.startsWith('/api/adapters/') && (path.endsWith('/models') || path.endsWith('/quota')))
    return { body: [] };
  if (path.startsWith('/api/adapters/')) return { body: adapter };
  if (path === '/api/plugins') return { body: { plugins: [plugin], safeMode: false } };
  if (path === '/api/plugins/bootstrap') return { body: { plugins: [], safeMode: false } };
  if (path === '/api/plugins/install') {
    return rawBody.includes('"preview":true')
      ? { body: { plugin: pluginPreview, preview: true, restartRequired: false } }
      : { body: { plugin: plugin, restartRequired: false } };
  }
  if (path === '/api/plugins/reorder') return { body: { plugins: [plugin] } };
  if (path.includes('/api/plugins/') && path.includes('/settings')) return { body: { plugin } };
  if (path.includes('/api/plugins/') && path.includes('/enable'))
    return { body: { plugin, restartRequired: false } };
  if (path.includes('/api/plugins/') && path.includes('/disable'))
    return { body: { plugin, restartRequired: false } };
  if (path.includes('/api/plugins/') && path.includes('/kv')) {
    if (method === 'DELETE') return { body: { deleted: true } };
    if (method === 'PUT') return { body: { scope: 'session:s1', key: 'k', value: 1 } };
    return { body: { scope: 'session:s1', key: 'k', value: 1 } };
  }
  if (path.startsWith('/api/plugins/') && method === 'DELETE') return { body: undefined, status: 204 };
  if (path === '/api/attachments')
    return { body: { id: 'a1', name: 'a', mediaType: 'image/png', size: 1, uri: '/u', previewUrl: '/p' } };
  if (path.startsWith('/api/attention/'))
    return { body: { acceptance: 'accepted', requestId: 'r1', sessionId: 's1' } };
  if (path === '/api/attention') return { body: [] };
  if (path === '/api/auth/status') return { body: { authEnabled: false, authenticated: true } };
  if (path === '/api/auth/login')
    return { body: { accessToken: 'tok', expiresAt: Date.now() + 60000, expiresInSeconds: 60 } };
  if (path === '/api/auth/logout') return { body: undefined, status: 204 };
  if (full.endsWith('/api/coordination/catalog?discover=1')) return { body: { adapters: [] } };
  if (path.startsWith('/api/coordination/catalog/') && method === 'DELETE')
    return { body: { removed: true } };
  if (path.startsWith('/api/coordination/catalog/') && method === 'PUT')
    return { body: { entry: coordProfile } };
  if (path === '/api/coordination/catalog/recommend') return { body: { recommendations: [coordProfile] } };
  if (path.startsWith('/api/coordination/catalog/'))
    return { body: { entry: coordProfile, profile: coordProfile } };
  if (path.startsWith('/api/coordination/catalog')) return { body: { entries: [coordProfile] } };
  if (path.startsWith('/api/coordination/runs/') && path.includes('/state/') && method === 'PUT')
    return { body: { entry: coordState } };
  if (path.startsWith('/api/coordination/runs/') && path.includes('/state/') && method === 'DELETE')
    return { body: { deleted: true } };
  if (path.startsWith('/api/coordination/runs/') && path.includes('/state/'))
    return { body: { entry: coordState } };
  if (path.startsWith('/api/coordination/runs/') && path.includes('/state'))
    return { body: { entries: [coordState] } };
  if (path.startsWith('/api/coordination/runs/') && path.includes('/close'))
    return { body: { run: coordRun } };
  if (path.startsWith('/api/coordination/runs/') && path.includes('/events'))
    return { body: { event: coordEvent } };
  if (
    path.startsWith('/api/coordination/runs/') &&
    method === 'GET' &&
    path.replace(/\?.*/, '').split('/').length > 5
  )
    return { body: coordSnapshot };
  if (path.startsWith('/api/coordination/runs/')) return { body: { run: coordRun } };
  if (path === '/api/coordination/runs' && method === 'POST') return { body: { run: coordRun } };
  if (path.startsWith('/api/coordination/runs')) return { body: { runs: [coordRun] } };
  if (path.startsWith('/api/coordination/participants/') && path.endsWith('/cancel'))
    return { body: { participant: null } };
  if (path.startsWith('/api/coordination/participants/') && path.endsWith('/integrate'))
    return { body: { status: 'integrated' } };
  if (path.startsWith('/api/coordination/participants/') && path.endsWith('/diff'))
    return { body: coordDiff };
  if (path.startsWith('/api/coordination/participants/'))
    return { body: { participant: coordParticipant, workspace: null, pendingMessages: [] } };
  if (path.startsWith('/api/coordination/participants'))
    return { body: { participants: [coordParticipant] } };
  if (path.startsWith('/api/coordination/messages/') && path.endsWith('/reply'))
    return { body: { message: coordMessage } };
  if (path.startsWith('/api/coordination/messages')) return { body: { messages: [coordMessage] } };
  if (path.startsWith('/api/coordination/journal'))
    return { body: { headSeq: 0, events: [], truncated: false } };
  if (path.startsWith('/api/coordination/sessions/')) return { body: coordSnapshot };
  if (path === '/api/coordination/send') return { body: { message: coordMessage } };
  if (path.startsWith('/api/sessions/') && path.includes('/files/read'))
    return {
      body: {
        kind: 'text',
        path: 'a.ts',
        fileKind: 'text',
        text: '',
        size: 0,
        mtimeMs: 0,
        truncated: false,
        binary: false,
      },
    };
  if (path.startsWith('/api/sessions/') && path.includes('/files/search'))
    return { body: { kind: 'search', query: 'foo', matches: [], truncated: false } };
  if (path.startsWith('/api/sessions/') && path.includes('/files'))
    return { body: { kind: 'directory', path: '', entries: [], truncated: false, total: 0 } };
  if (path.startsWith('/api/sessions/') && path.includes('/git/context'))
    return { body: { cwd: '/w', isGitRepo: true } };
  if (path.startsWith('/api/sessions/') && path.includes('/git/history'))
    return { body: { state: 'ok', commits: [] } };
  if (path.startsWith('/api/sessions/') && path.includes('/git/status'))
    return { body: { state: 'ok', files: [], omittedFiles: 0 } };
  if (path.startsWith('/api/sessions/') && path.includes('/git/patch'))
    return { body: { state: 'ok', patches: '', fragments: [] } };
  if (path.startsWith('/api/sessions/') && path.includes('/git/blob'))
    return { body: { state: 'ok', text: '', truncated: false } };
  if (path === '/api/health') return { body: { ok: true, version: '1', startedAt: 1, uptimeMs: 1 } };
  if (path === '/api/info')
    return {
      body: {
        name: 'd',
        version: '1',
        contractVersion: 4,
        startedAt: 1,
        cwd: '/w',
        turnTimeoutMs: 1,
        adapters: [adapter],
      },
    };
  if (path === '/api/bootstrap')
    return {
      body: {
        info: {
          name: 'd',
          version: '1',
          contractVersion: 4,
          startedAt: 1,
          cwd: '/w',
          turnTimeoutMs: 1,
          adapters: [adapter],
        },
        sessions: [session],
        workspaces: [workspace],
        panes: [pane],
      },
    };
  if (path.startsWith('/api/fs/dirs')) return { body: { path: '/w', parent: null, home: '/w', entries: [] } };
  if (path.startsWith('/api/fs/files'))
    return { body: { root: '/w', query: '', files: [], truncated: false } };
  if (path.startsWith('/api/panes/') && method === 'DELETE') return { body: undefined, status: 204 };
  if (path.startsWith('/api/panes'))
    return { body: method === 'GET' && path === '/api/panes' ? [pane] : pane };
  if (path === '/api/workspaces/') return { body: workspace };
  if (path.includes('/worktrees') && method === 'POST')
    return { body: { workspace, subworkspace: { cwd: '/w', name: 'w', kind: 'folder' } } };
  if (path.includes('/worktrees') && method === 'DELETE') return { body: workspace };
  if (path.startsWith('/api/workspaces') && method === 'DELETE') return { body: undefined, status: 204 };
  if (path.startsWith('/api/workspaces') && method === 'GET' && path === '/api/workspaces')
    return { body: [workspace] };
  if (path.startsWith('/api/workspaces')) return { body: workspace };
  if (path.startsWith('/api/policy/explain'))
    return { body: { action: 'allow_once', rule: null, reason: 'ok' } };
  if (path.startsWith('/api/policy')) return { body: undefined, status: 204 };
  if (path.startsWith('/api/sessions') && path.includes('/messages')) return { body: [] };
  if (path.startsWith('/api/sessions') && path.includes('/view'))
    return {
      body: {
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
      },
    };
  if (path.startsWith('/api/sessions') && path.includes('/recall/preview'))
    return { body: { query: '', candidates: [], totalTokens: 0 } };
  if (path === '/api/recall/config') return { body: {} };
  if (path === '/api/recall/rebuild') return { body: { sessions: 0, chunks: 0 } };
  if (path.includes('/pointer'))
    return {
      body: {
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
      },
    };
  if (path.includes('/draft') && method === 'DELETE') return { body: undefined, status: 204 };
  if (path.includes('/draft')) return { body: { sessionId: 's1', text: '', references: [], updatedAt: 1 } };
  if (path.startsWith('/api/prompts/history')) return { body: [] };
  if (path.includes('/history')) return { body: { messages: [] } };
  if (path.includes('/sessions') && path.includes('/commands')) return { body: [] };
  if (path.includes('/sessions') && path.includes('/mcp')) return { body: [] };
  if (path.includes('/sessions') && path.includes('/compact')) return { body: { status: 'completed' } };
  if (path.includes('/sessions') && path.includes('/prompt'))
    return { body: { sessionId: 's1', accepted: true, state: 'idle' } };
  if (path.includes('/sessions') && method === 'DELETE') return { body: undefined, status: 204 };
  if (path.includes('/sessions') && method === 'GET' && path === '/api/sessions') return { body: [session] };
  if (path.includes('/sessions') && method === 'GET') return { body: session };
  if (
    path.includes('/sessions') &&
    ['close', 'rollback', 'shell', 'stop', 'interrupt', 'steer'].some((x) => path.includes(x))
  )
    return { body: undefined, status: 204 };
  if (path.includes('/sessions')) return { body: session };
  if (path.startsWith('/api/logs/stream')) return { body: undefined, status: 200 };
  if (path.startsWith('/api/logs')) return { body: { entries: [], lastId: 0 } };
  return { body: {} };
}
