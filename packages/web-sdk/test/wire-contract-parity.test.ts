import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  ATTENTION_OUTCOMES,
  HARNESS_STATES,
  TOOL_OPERATIONS,
} from '@dirijen/protocol';
import {
  attentionListDecoder,
  messagesDecoder,
  sessionDecoder,
} from '../src/client/runtime/wire-core-schemas.ts';
import { WireDecodeError } from '../src/client/runtime/wire-decode.ts';
import {
  adapterDecoder,
  pluginBootstrapDecoder,
  pluginKvGetDecoder,
  pluginListDecoder,
  viewDecoder,
} from '../src/client/runtime/wire-domain-schemas.ts';
import {
  coordinationCatalogDecoder,
  coordinationSnapshotDecoder,
  filesListDecoder,
  filesTextDecoder,
} from '../src/client/runtime/wire-feature-schemas.ts';
import type { CatalogTierId, UpsertCatalogProfileRequest } from '../src/contracts/coordination.ts';
import { FILE_KINDS } from '../src/contracts/file-kind.ts';
import type {
  PluginBootstrapEntry,
  PluginKvScope,
  PluginKvScopeKey,
  PluginSnapshot,
} from '../src/contracts/plugins.ts';
import {
  AUTO_SETTLE_MODES,
  type AutoSettleMode,
  COORD_WORKSPACE_MODES,
  COST_TIERS,
  type CoordWorkspaceMode,
  WORKSPACE_MODES,
} from '../src/contracts/vocabularies.ts';
import {
  PLUGIN_CAPABILITIES,
  PLUGIN_LAYERS,
  PLUGIN_LIFECYCLE_STATES,
  PLUGIN_SETTING_TYPES,
  PLUGIN_SOURCE_TYPES,
} from '../src/plugins/manifest.ts';

const pluginSnapshotFixture = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  displayName: 'P1',
  version: '1.0.0',
  sourceType: 'builtin',
  sourcePath: '/plugins/p1',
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
  ...overrides,
});

const adapterFixture = (attention: Record<string, unknown> = {}) => ({
  id: 'a1',
  name: 'A1',
  tier: 'T1',
  source: 'builtin',
  capabilities: { streaming: true, resume: true, mcp: false, images: false },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  attention: {
    structured: true,
    kinds: [],
    outcomes: [],
    persistence: 'none',
    policyBinding: false,
    policyIntercept: false,
    ...attention,
  },
  probe: null,
  models: { selectable: true, listable: true },
  quota: { reportable: true },
  session: { longLived: false, importable: true, history: true },
  permissions: { modes: [] },
  effort: { levels: [] },
});

const participantFixture = (mode: CoordWorkspaceMode, autoSettle: AutoSettleMode) => ({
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
  autoSettle,
  workspace: {
    id: 'w1',
    participantId: 'p1',
    rootCwd: '/workspace',
    worktreePath: '/workspace/wt',
    branch: 'dirijen/p1',
    baseCommit: 'abc1234',
    mode,
    createdAt: 1,
    integratedAt: null,
  },
  createdAt: 1,
  updatedAt: 1,
});

test('file-kind and tool-operation wire schemas stay aligned with canonical vocabularies', () => {
  for (const fileKind of FILE_KINDS) {
    const list = filesListDecoder({
      kind: 'directory',
      path: '/workspace',
      entries: [{ name: 'a.ts', path: '/workspace/a.ts', kind: 'file', fileKind }],
      truncated: false,
      total: 1,
    });
    assert.equal(list.entries[0]?.fileKind, fileKind);
    const text = filesTextDecoder({
      kind: 'text',
      path: '/workspace/a.ts',
      fileKind,
      text: '',
      size: 0,
      mtimeMs: 0,
      truncated: false,
      binary: false,
    });
    assert.equal(text.fileKind, fileKind);
  }
  assert.throws(
    () =>
      filesTextDecoder({
        kind: 'text',
        path: 'a',
        fileKind: 'bogus',
        text: '',
        size: 0,
        mtimeMs: 0,
        truncated: false,
        binary: false,
      }),
    WireDecodeError,
  );

  for (const operation of TOOL_OPERATIONS) {
    const [message] = messagesDecoder([
      {
        id: 'm1',
        sessionId: 's1',
        seq: 1,
        at: 1,
        role: 'assistant',
        blocks: [
          {
            type: 'tool_call',
            id: 't1',
            name: 'tool',
            status: 'ok',
            activity: { operation },
          },
        ],
      },
    ]);
    assert.equal(message?.blocks[0]?.type, 'tool_call');
  }
  assert.throws(
    () =>
      messagesDecoder([
        {
          id: 'm1',
          sessionId: 's1',
          seq: 1,
          at: 1,
          role: 'assistant',
          blocks: [
            { type: 'tool_call', id: 't1', name: 'tool', status: 'ok', activity: { operation: 'bogus' } },
          ],
        },
      ]),
    WireDecodeError,
  );
});

test('coordination wire schemas accept canonical cost tiers, workspace modes, and open CatalogTierIds', () => {
  const builtinTier: CatalogTierId = 'db';
  const customTier: CatalogTierId = 'team';
  const request: UpsertCatalogProfileRequest = {
    adapterId: 'a1',
    model: null,
    goodFor: 'custom tier',
    scope: customTier,
  };
  assert.equal(builtinTier, 'db');
  assert.equal(request.scope, 'team');

  for (const costTier of COST_TIERS) {
    const decoded = coordinationCatalogDecoder({
      entries: [
        {
          id: 'profile',
          title: 'Profile',
          adapterId: 'a1',
          model: null,
          costTier,
          capabilities: [],
          goodFor: '',
          ready: true,
          source: 'team',
        },
      ],
    });
    assert.equal(decoded.entries[0]?.costTier, costTier);
    assert.equal(decoded.entries[0]?.source, 'team');
  }
  assert.throws(
    () =>
      coordinationCatalogDecoder({
        entries: [
          {
            id: 'profile',
            title: 'Profile',
            adapterId: 'a1',
            model: null,
            costTier: 'gold',
            capabilities: [],
            goodFor: '',
            ready: true,
            source: 'db',
          },
        ],
      }),
    WireDecodeError,
  );

  for (const workspaceMode of WORKSPACE_MODES) {
    const [message] = messagesDecoder([
      {
        id: 'm1',
        sessionId: 's1',
        seq: 1,
        at: 1,
        role: 'user',
        blocks: [],
        coordinationTargets: [
          {
            referenceId: 'r1',
            kind: 'agent-profile',
            label: 'Agent',
            name: 'agent',
            costTier: 'standard',
            workspaceMode,
          },
        ],
      },
    ]);
    assert.equal(message?.coordinationTargets?.[0]?.workspaceMode, workspaceMode);
  }
  assert.throws(
    () =>
      messagesDecoder([
        {
          id: 'm1',
          sessionId: 's1',
          seq: 1,
          at: 1,
          role: 'user',
          blocks: [],
          coordinationTargets: [
            { referenceId: 'r1', kind: 'agent-profile', label: 'A', name: 'a', workspaceMode: 'bogus' },
          ],
        },
      ]),
    WireDecodeError,
  );

  for (const mode of COORD_WORKSPACE_MODES) {
    for (const autoSettle of AUTO_SETTLE_MODES) {
      const decoded = coordinationSnapshotDecoder({
        sessionId: null,
        rootId: 'r1',
        selfParticipant: null,
        participants: [participantFixture(mode, autoSettle)],
        messages: [],
        events: [],
        headSeq: 0,
        truncated: false,
        pendingAnswerCount: 0,
      });
      assert.equal(decoded.participants[0]?.workspace?.mode, mode);
      assert.equal(decoded.participants[0]?.autoSettle, autoSettle);
    }
  }
  assert.throws(
    () =>
      coordinationSnapshotDecoder({
        sessionId: null,
        rootId: 'r1',
        selfParticipant: null,
        participants: [participantFixture('shared' as CoordWorkspaceMode, 'on_turn_end')],
        messages: [],
        events: [],
        headSeq: 0,
        truncated: false,
        pendingAnswerCount: 0,
      }),
    WireDecodeError,
  );
});

test('view wire decoder accepts additive chunk/paging metadata and rejects malformed chunks', () => {
  const baseView = {
    sessionId: 's1',
    view: 'full',
    source: 'dirijen-log',
    projectionHeadSeq: 4,
    markdown: 'line1\nline2',
    lines: ['line1', 'line2'],
    pointers: [],
    totalLines: 2,
    tokens: 2,
    truncated: false,
  };
  const decoded = viewDecoder({
    ...baseView,
    chunks: [
      {
        index: 1,
        startLine: 1,
        endLine: 2,
        lineCount: 2,
        wordCount: 2,
        cursor: 'chunk:1',
      },
    ],
    cursor: 'chunk:1',
    nextCursor: 'chunk:2',
  });
  assert.equal(decoded.chunks?.[0]?.cursor, 'chunk:1');
  assert.equal(decoded.cursor, 'chunk:1');
  assert.equal(decoded.nextCursor, 'chunk:2');
  assert.equal(viewDecoder(baseView).chunks, undefined);
  assert.throws(
    () =>
      viewDecoder({
        ...baseView,
        chunks: [{ index: 1, startLine: 1, endLine: 2, lineCount: 2, wordCount: 2 }],
      }),
    WireDecodeError,
  );
  assert.throws(() => viewDecoder({ ...baseView, cursor: 1 }), WireDecodeError);
});

test('plugin and adapter wire schemas enforce the shared plugin/protocol vocabularies', () => {
  const snapshot: PluginSnapshot = {
    id: 'demo',
    displayName: 'Demo',
    version: '1.0.0',
    sourceType: 'user',
    sourcePath: '/workspace/plugins/demo',
    layer: 'user',
    priority: 0,
    loadOrder: 0,
    enabled: true,
    status: 'active',
    lastError: null,
    capabilities: ['ui:slots'],
    requires: [],
    after: [],
    before: [],
    settings: {},
    grantedCaps: ['ui:slots'],
  };
  const entry: PluginBootstrapEntry = {
    id: snapshot.id,
    layer: snapshot.layer,
    priority: snapshot.priority,
    loadOrder: snapshot.loadOrder,
  };
  assert.equal(pluginListDecoder({ plugins: [snapshot], safeMode: false }).plugins[0]?.sourceType, 'user');
  assert.equal(pluginBootstrapDecoder({ plugins: [entry], safeMode: false }).plugins[0]?.layer, 'user');

  const allCaps = [...PLUGIN_CAPABILITIES];
  assert.equal(allCaps.length, PLUGIN_CAPABILITIES.length);
  for (const sourceType of PLUGIN_SOURCE_TYPES) {
    const decoded = pluginListDecoder({
      plugins: [pluginSnapshotFixture({ sourceType })],
      safeMode: false,
    });
    assert.equal(decoded.plugins[0]?.sourceType, sourceType);
  }
  for (const layer of PLUGIN_LAYERS) {
    assert.equal(
      pluginBootstrapDecoder({ plugins: [pluginSnapshotFixture({ layer })], safeMode: false }).plugins[0]
        ?.layer,
      layer,
    );
  }
  for (const status of PLUGIN_LIFECYCLE_STATES) {
    const decoded = pluginListDecoder({
      plugins: [pluginSnapshotFixture({ status })],
      safeMode: false,
    });
    assert.equal(decoded.plugins[0]?.status, status);
  }
  const withAllCaps = pluginListDecoder({
    plugins: [pluginSnapshotFixture({ capabilities: allCaps, grantedCaps: allCaps })],
    safeMode: false,
  });
  assert.deepEqual(withAllCaps.plugins[0]?.capabilities, allCaps);
  assert.deepEqual(withAllCaps.plugins[0]?.grantedCaps, allCaps);

  for (const settingType of PLUGIN_SETTING_TYPES) {
    const property =
      settingType === 'array' ? { type: 'array', items: { type: 'string' } } : { type: settingType };
    const decoded = pluginListDecoder({
      plugins: [
        pluginSnapshotFixture({ settingsSchema: { type: 'object', properties: { value: property } } }),
      ],
      safeMode: false,
    });
    assert.equal(decoded.plugins[0]?.settingsSchema?.properties?.['value']?.type, settingType);
  }

  assert.throws(
    () => pluginListDecoder({ plugins: [pluginSnapshotFixture({ sourceType: 'plugin' })], safeMode: false }),
    WireDecodeError,
  );
  assert.throws(
    () => pluginListDecoder({ plugins: [pluginSnapshotFixture({ layer: 'root' })], safeMode: false }),
    WireDecodeError,
  );
  assert.throws(
    () => pluginListDecoder({ plugins: [pluginSnapshotFixture({ status: 'bogus' })], safeMode: false }),
    WireDecodeError,
  );
  assert.throws(
    () =>
      pluginListDecoder({
        plugins: [pluginSnapshotFixture({ capabilities: ['bogus'] })],
        safeMode: false,
      }),
    WireDecodeError,
  );
  assert.throws(
    () =>
      pluginListDecoder({
        plugins: [
          pluginSnapshotFixture({
            settingsSchema: { type: 'object', properties: { value: { type: 'date' } } },
          }),
        ],
        safeMode: false,
      }),
    WireDecodeError,
  );

  for (const kind of ATTENTION_KINDS) {
    const [request] = attentionListDecoder([
      { id: 'r1', sessionId: 's1', generation: 1, kind, title: 'Title', createdAt: 1, canDefer: false },
    ]);
    assert.equal(request?.kind, kind);
  }
  for (const optionKind of ATTENTION_OPTION_KINDS) {
    const [request] = attentionListDecoder([
      {
        id: 'r1',
        sessionId: 's1',
        generation: 1,
        kind: 'permission',
        title: 'Title',
        createdAt: 1,
        canDefer: false,
        options: [{ id: 'o1', label: 'Option', kind: optionKind }],
      },
    ]);
    assert.equal(request?.options?.[0]?.kind, optionKind);
  }
  for (const outcome of ATTENTION_OUTCOMES) {
    for (const kind of ATTENTION_KINDS) {
      const decoded = adapterDecoder(adapterFixture({ kinds: [kind], outcomes: [outcome] }));
      assert.equal(decoded.attention.kinds[0], kind);
      assert.equal(decoded.attention.outcomes[0], outcome);
    }
  }
  for (const onNoAnswer of ['deny', 'cancel', 'defer', 'allow_once']) {
    const decoded = adapterDecoder({ ...adapterFixture(), onNoAnswer });
    assert.equal(decoded.onNoAnswer, onNoAnswer);
  }
  assert.throws(() => adapterDecoder(adapterFixture({ kinds: ['bogus'], outcomes: [] })), WireDecodeError);
  assert.throws(() => adapterDecoder(adapterFixture({ kinds: [], outcomes: ['bogus'] })), WireDecodeError);

  for (const state of [...HARNESS_STATES, 'done' as const]) {
    const opened = sessionDecoder({
      id: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      cwd: '/workspace',
      state,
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
    assert.equal(opened.state, state);
  }
  assert.throws(
    () =>
      sessionDecoder({
        id: 's1',
        adapterId: 'a1',
        parentSessionId: null,
        cwd: '/workspace',
        state: 'bogus',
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
      }),
    WireDecodeError,
  );

  const scopes: readonly PluginKvScope[] = ['global', 'workspace:w1', 'session:s1'];
  for (const scope of scopes) {
    const key: PluginKvScopeKey = scope;
    assert.equal(pluginKvGetDecoder({ scope: key, entries: {} }).scope, scope);
  }
  assert.throws(() => pluginKvGetDecoder({ scope: 'workspace', entries: {} }), WireDecodeError);
});
