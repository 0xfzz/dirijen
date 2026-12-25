/**
 * Deterministic, zero-network data fixtures for the component gallery.
 *
 * Everything here is synthetic and neutral (`/workspace/...`, `example.com`)
 * so the gallery never exposes local machine paths from AGENTS.md §1.
 */
import type {
  AdapterSummary,
  AttentionRequest,
  DecoratedAdapterInfo,
  ManagedAdapterSnapshot,
  Message,
  Session,
  SessionDirEntry,
  SessionGitContext,
  Workspace,
} from '@dirijen/web-sdk';

export const GALLERY_SESSION_ID = 'ses_gallery_main';
export const GALLERY_WORKSPACE_ID = 'ws_gallery';
export const GALLERY_CWD = '/workspace/dirijen';

export const CREATED_AT = 1_700_000_000_000;

export const adapterInfo: DecoratedAdapterInfo = {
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

export const betaAdapterInfo: DecoratedAdapterInfo = {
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
