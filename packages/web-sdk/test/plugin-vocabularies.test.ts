import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coordinationMentionTemplateEntryOfReference } from '../src/contracts/coordination-mentions.ts';
import {
  AGENT_COST_TIERS,
  AGENT_WORKSPACE_MODES,
  buildPromptReference,
} from '../src/contracts/prompt-reference.ts';
import {
  AUTO_SETTLE_MODES,
  COORD_WORKSPACE_MODES,
  COST_TIERS,
  WORKSPACE_MODES,
} from '../src/contracts/vocabularies.ts';
import {
  PLUGIN_CAPABILITIES,
  PLUGIN_LAYER_RANK,
  PLUGIN_LAYERS,
  PLUGIN_LIFECYCLE_STATES,
  PLUGIN_SETTING_TYPES,
  PLUGIN_SOURCE_RANK,
  PLUGIN_SOURCE_TYPES,
  validatePluginManifest,
} from '../src/plugins/manifest.ts';
import { ALLOWED_SETTING_TYPES, settingsSchemaProblems } from '../src/shared/manifest-validation.ts';
import * as pluginVocab from '../src/shared/plugin-vocabularies.ts';
import { fnv1a32, fnv1a32Hex } from '../src/shared/primitives.ts';

test('plugin vocabularies are single-sourced and re-exported with identity preserved', () => {
  assert.equal(PLUGIN_LAYERS, pluginVocab.PLUGIN_LAYERS);
  assert.equal(PLUGIN_LAYER_RANK, pluginVocab.PLUGIN_LAYER_RANK);
  assert.equal(PLUGIN_SOURCE_TYPES, pluginVocab.PLUGIN_SOURCE_TYPES);
  assert.equal(PLUGIN_SOURCE_RANK, pluginVocab.PLUGIN_SOURCE_RANK);
  assert.equal(PLUGIN_LIFECYCLE_STATES, pluginVocab.PLUGIN_LIFECYCLE_STATES);
  assert.equal(PLUGIN_CAPABILITIES, pluginVocab.PLUGIN_CAPABILITIES);
  assert.equal(PLUGIN_SETTING_TYPES, pluginVocab.PLUGIN_SETTING_TYPES);
  assert.equal(ALLOWED_SETTING_TYPES.size, PLUGIN_SETTING_TYPES.length);
  for (const type of PLUGIN_SETTING_TYPES) {
    assert.equal(ALLOWED_SETTING_TYPES.has(type), true);
  }
  assert.deepEqual([...PLUGIN_SOURCE_TYPES], ['builtin', 'cli', 'workspace', 'user', 'npm']);
});

test('manifest validation consumes the canonical capability, layer, and setting-type arrays', () => {
  assert.deepEqual(
    validatePluginManifest({
      id: 'all-caps',
      displayName: 'All Caps',
      apiVersion: '*',
      layer: 'override',
      capabilities: [...PLUGIN_CAPABILITIES],
    }),
    [],
  );
  assert.ok(
    validatePluginManifest({ id: 'p', displayName: 'P', apiVersion: '*', capabilities: ['nope'] }).length > 0,
  );
  for (const type of PLUGIN_SETTING_TYPES) {
    const property = type === 'array' ? { type: 'array', items: { type: 'string' } } : { type };
    assert.deepEqual(
      settingsSchemaProblems({ type: 'object', properties: { value: property } }),
      [],
      `setting type ${type} is accepted`,
    );
  }
  assert.ok(
    settingsSchemaProblems({ type: 'object', properties: { value: { type: 'date' } } }).length > 0,
    'unknown setting type rejected',
  );
});

test('coordination/agent vocabularies are shared across contracts and wire-facing helpers', () => {
  assert.equal(AGENT_COST_TIERS, COST_TIERS);
  assert.equal(AGENT_WORKSPACE_MODES, WORKSPACE_MODES);
  assert.deepEqual([...COST_TIERS], ['free', 'economy', 'standard', 'frontier']);
  assert.deepEqual([...WORKSPACE_MODES], ['shared', 'isolated', 'readonly']);
  assert.deepEqual([...COORD_WORKSPACE_MODES], ['isolated', 'readonly']);
  assert.deepEqual([...AUTO_SETTLE_MODES], ['on_turn_end', 'explicit_only']);
});

test('fnv1a32 matches standard FNV-1a vectors and preserves prompt-reference ids', () => {
  assert.equal(fnv1a32(''), 0x811c9dc5);
  assert.equal(fnv1a32('a'), 0xe40c292c);
  assert.equal(fnv1a32('foobar'), 0xbf9cf968);
  assert.equal(fnv1a32Hex(''), '811c9dc5');
  assert.equal(fnv1a32Hex('foobar'), 'bf9cf968');

  const first = buildPromptReference({
    kind: 'file',
    label: '/workspace/src/app.ts',
    range: { start: 1, end: 2 },
  });
  const second = buildPromptReference({
    kind: 'file',
    label: '/workspace/src/app.ts',
    range: { start: 1, end: 2 },
  });
  assert.ok(first && second);
  assert.equal(first.id, second.id);
  assert.equal(first.id.length, 8);
});

test('mention template mapper trims optional fields and maps spawn/attach options declaratively', () => {
  const spawn = coordinationMentionTemplateEntryOfReference({
    id: 'ref-1',
    kind: 'agent-profile',
    name: ' profile ',
    profileId: '  backend ',
    adapterId: ' adapter-a ',
    model: ' model-a ',
    costTier: 'frontier',
    agentOptions: {
      role: ' coder ',
      name: '  Spawner ',
      workspaceMode: 'isolated',
      baseRef: ' main ',
      fromParticipantId: ' p0 ',
      dependsOn: ['p0'],
      includeDirty: false,
      effort: ' high ',
      permissionMode: ' plan ',
      maxCostTier: 'standard',
      autoSettle: 'explicit_only',
    },
  });
  assert.deepEqual(spawn, {
    kind: 'spawn',
    ref: 'ref-1',
    profile: 'backend',
    adapter: 'adapter-a',
    model: 'model-a',
    cost: 'frontier',
    role: 'coder',
    name: 'Spawner',
    workspace: 'isolated',
    baseRef: 'main',
    fromParticipantId: 'p0',
    dependsOn: ['p0'],
    includeDirty: false,
    effort: 'high',
    permission: 'plan',
    maxCost: 'standard',
    autoSettle: 'explicit_only',
  });

  const attach = coordinationMentionTemplateEntryOfReference({
    id: 'ref-2',
    kind: 'agent-session',
    name: ' Fallback ',
    sessionId: ' ses_1 ',
    adapterId: ' adapter-b ',
    agentOptions: { role: ' peer ', autoSettle: 'on_turn_end' },
  });
  assert.deepEqual(attach, {
    kind: 'attach',
    ref: 'ref-2',
    session: 'ses_1',
    adapter: 'adapter-b',
    role: 'peer',
    name: 'Fallback',
    autoSettle: 'on_turn_end',
  });

  assert.equal(
    coordinationMentionTemplateEntryOfReference({
      id: 'ref-3',
      kind: 'agent-profile',
      name: 'missing',
      profileId: '   ',
    }),
    null,
  );
});
