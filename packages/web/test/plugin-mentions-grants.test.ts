/**
 * Regression coverage for plugin mention grant staging:
 * queued pins stay isolated, turn-scoped mentions revoke pins, zero-mention
 * steers do not mint an active turn, and overlapping modes narrow rather than
 * escalate.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginAgentToolDispatcher } from '../src/server/agent-tools/plugin-dispatch-types.ts';
import { createPluginExecutionGrantStore } from '../src/server/agent-tools/plugin-execution-grants.ts';
import { compilePluginMentions } from '../src/server/routes/mentions/plugin-mentions.ts';

function reference(scope: 'turn' | 'session', mode: 'read-write' | 'read-only', tools: string[]) {
  return {
    id: 'ref_1',
    kind: 'plugin',
    name: 'Example Home Camera',
    token: '@plugin:example-home-camera',
    path: 'example-home-camera',
    serialized: 'Example Home Camera',
    data: { pluginId: 'example-home-camera', scope, mode, tools },
  };
}

function dispatcher(): PluginAgentToolDispatcher {
  return {
    guide: async () => ({
      ok: true,
      plugins: [
        {
          id: 'example-home-camera',
          name: 'Example Home Camera',
          displayName: 'Example Home Camera',
          description: 'Camera tools',
          toolNames: ['status', 'pause'],
          readOnly: false,
          destructive: false,
        },
      ],
    }),
  } as unknown as PluginAgentToolDispatcher;
}

test('queued session pins do not authorize the running turn until promotion', async () => {
  const grantStore = createPluginExecutionGrantStore();
  const dispatch = dispatcher();
  grantStore.stageTurn('ses_1', []);

  const compiled = await compilePluginMentions({
    sessionId: 'ses_1',
    references: [reference('session', 'read-write', ['status'])],
    proseText: '@plugin:example-home-camera',
    dispatcher: dispatch,
    grantStore,
    placement: { kind: 'queue', requestId: 'req_q' },
  });
  assert.equal(compiled.grants.length, 1);
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'status', false).allowed, false);

  grantStore.clearTurn('ses_1');
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'status', false).allowed, false);
  assert.equal(grantStore.promoteQueuedTurn('ses_1', 'req_q'), true);
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'status', false).allowed, true);
});

test('turn-scoped mention revokes a previous session pin and zero-mention steer does not mint activeTurn', async () => {
  const grantStore = createPluginExecutionGrantStore();
  const dispatch = dispatcher();
  grantStore.pinForSession('ses_1', {
    pluginId: 'example-home-camera',
    tools: ['status'],
    mode: 'read-write',
  });

  await compilePluginMentions({
    sessionId: 'ses_1',
    references: [reference('turn', 'read-write', ['status'])],
    proseText: '@plugin:example-home-camera',
    dispatcher: dispatch,
    grantStore,
    placement: { kind: 'stage' },
  });
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'status', false).allowed, true);
  grantStore.clearTurn('ses_1');
  assert.equal(
    grantStore.isAuthorized('ses_1', 'example-home-camera', 'status', false).allowed,
    false,
    'turn-scoped mention unpinned the plugin',
  );

  grantStore.enqueueTurn('ses_1', 'req_q', [
    { pluginId: 'example-home-camera', tools: ['pause'], mode: 'read-write' },
  ]);
  await compilePluginMentions({
    sessionId: 'ses_1',
    references: [],
    proseText: 'just a steer',
    dispatcher: dispatch,
    grantStore,
    placement: { kind: 'merge' },
  });
  assert.equal(grantStore.hasActiveTurn('ses_1'), false);
  grantStore.clearTurn('ses_1');
  assert.equal(grantStore.promoteQueuedTurn('ses_1'), true);
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'pause', false).allowed, true);
});

test('multiple mentions of one plugin narrow mode instead of widening it', async () => {
  const grantStore = createPluginExecutionGrantStore();
  const compiled = await compilePluginMentions({
    sessionId: 'ses_1',
    references: [
      reference('turn', 'read-only', ['status']),
      { ...reference('turn', 'read-write', ['pause']), id: 'ref_2' },
    ],
    proseText: '@plugin:example-home-camera',
    dispatcher: dispatcher(),
    grantStore,
    placement: { kind: 'stage' },
  });
  assert.equal(compiled.mentions[0]?.mode, 'read-only');
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'status', true).allowed, true);
  assert.equal(grantStore.isAuthorized('ses_1', 'example-home-camera', 'pause', false).allowed, false);
});
