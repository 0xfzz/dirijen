import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertSpecApprovedBeforeSpawn,
  IntakeProviderRegistry,
  type ParticipantId,
  RecipeGuidanceError,
  specApprovalKey,
} from '../src/index.ts';

test('IntakeProviderRegistry enforces unique ids, polls registered providers, and unregisters cleanly', async () => {
  const registry = new IntakeProviderRegistry();
  const provider = {
    id: 'tracker',
    displayName: 'Tracker',
    poll: async () => ({
      items: [{ providerId: 'tracker', externalId: 'ISSUE-1', title: 'Fix bug', cwd: '/workspace' }],
    }),
  };
  registry.register(provider);
  assert.throws(() => registry.register(provider), /already registered/);
  assert.throws(() => registry.register({ ...provider, id: '  ' }), /non-empty/);
  const items = await registry.pollAll();
  assert.equal(items.length, 1);
  assert.equal(items[0]?.externalId, 'ISSUE-1');
  assert.equal(registry.unregister('tracker'), true);
  assert.equal(registry.list().length, 0);
});

test('assertSpecApprovedBeforeSpawn blocks spawns until spec approval is recorded', () => {
  const rootId = 'par_root' as ParticipantId;
  const values = new Map<string, unknown>();
  const store = {
    getStateEntry: (_root: ParticipantId, key: string) =>
      values.has(key)
        ? {
            rootId,
            key,
            value: values.get(key),
            version: 1,
            updatedBy: 'operator',
            updatedAt: 0,
          }
        : null,
  };

  assert.doesNotThrow(() => assertSpecApprovedBeforeSpawn(store, rootId, { required: false }));
  assert.throws(() => assertSpecApprovedBeforeSpawn(store, rootId, { required: true }), RecipeGuidanceError);
  values.set(specApprovalKey(rootId), { status: 'draft' });
  assert.throws(() => assertSpecApprovedBeforeSpawn(store, rootId, { required: true }), RecipeGuidanceError);
  values.set(specApprovalKey(rootId), { status: 'approved', artifactRef: 'plan.md' });
  assert.doesNotThrow(() => assertSpecApprovedBeforeSpawn(store, rootId, { required: true }));
});
