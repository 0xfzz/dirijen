/**
 * A harness report is a fact about the turn that produced it, not a standing
 * claim about the next one. Changing a setting invalidates the previous report:
 * showing "Active: old-model" after the user picked new-model contradicts the
 * selection until the harness reports again.
 *
 * Both settings share `updateSetting`, so both reports are covered here.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AgentEvent, type AgentSession, defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';

const MODES = [
  { id: 'default', name: 'Default' },
  { id: 'plan', name: 'Plan' },
];

function harness() {
  const reports: AgentEvent[] = [];
  const adapter = defineAdapter({
    id: 'reported',
    name: 'Reporting Harness',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, selectModel: true, modes: true },
    probe: async () => ({
      installed: true,
      binary: 'reported',
      version: '1',
      auth: { state: 'unknown' },
    }),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(): Promise<AgentSession> {
      return {
        nativeId: 'native-1',
        async *send(run) {
          const started: AgentEvent = {
            type: 'session.started',
            sessionId: 'native-1',
            ...(run.model === undefined ? {} : { model: run.model }),
            modes: { available: MODES, current: run.permissionMode ?? 'default' },
          };
          reports.push(started);
          yield started;
          yield { type: 'usage', contextTokens: 40_000, contextWindow: 200_000 };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async setModel() {},
        async setMode() {},
        async close() {},
      };
    },
  });
  return { adapter, reports };
}

async function world() {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-reported-'));
  const { adapter, reports } = harness();
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });
  return {
    d,
    reports,
    async done() {
      await d.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('a changed model invalidates the model the harness reported on the last turn', async () => {
  const { d, reports, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'reported', cwd: '/workspace', onNoAnswer: 'deny' });
    await d.sessions.setModel(session.id, 'old-model');
    await d.sessions.prompt(session.id, 'one');
    assert.equal((await d.sessions.get(session.id)).activeModel, 'old-model');
    assert.equal((await d.sessions.get(session.id)).usage?.contextWindow, 200_000);

    const switched = await d.sessions.setModel(session.id, 'new-model');
    assert.equal(switched.model, 'new-model');
    assert.equal(switched.activeModel, undefined, 'the old-model report is no longer the active model');
    assert.equal((await d.sessions.get(session.id)).activeModel, undefined, '...in storage too');
    assert.equal(switched.usage?.contextWindow, undefined, 'the old model window is gone');
    assert.equal(switched.usage?.contextTokens, 40_000, 'occupancy still stands');

    await d.sessions.prompt(session.id, 'two');
    assert.equal(
      (await d.sessions.get(session.id)).activeModel,
      'new-model',
      'the next turn reports the new model again',
    );
    assert.equal((await d.sessions.get(session.id)).usage?.contextWindow, 200_000, 'and its window');
    assert.ok(
      reports.some((e) => e.type === 'session.started' && e.model === 'new-model'),
      'the harness really did report the switch',
    );
  } finally {
    await done();
  }
});

test('a changed mode invalidates the mode the harness reported on the last turn', async () => {
  const { d, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'reported', cwd: '/workspace', onNoAnswer: 'deny' });
    await d.sessions.setMode(session.id, 'plan');
    await d.sessions.prompt(session.id, 'one');
    assert.equal((await d.sessions.get(session.id)).modeCurrent, 'plan');

    const switched = await d.sessions.setMode(session.id, 'default');
    assert.equal(switched.permissionMode, 'default');
    assert.equal(switched.modeCurrent, undefined, 'the plan report is no longer the current mode');

    await d.sessions.prompt(session.id, 'two');
    assert.equal((await d.sessions.get(session.id)).modeCurrent, 'default');
  } finally {
    await done();
  }
});

test('resetting a model to the harness default also drops the stale report', async () => {
  const { d, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'reported', cwd: '/workspace', onNoAnswer: 'deny' });
    await d.sessions.setModel(session.id, 'old-model');
    await d.sessions.prompt(session.id, 'one');
    assert.equal((await d.sessions.get(session.id)).activeModel, 'old-model');

    const reset = await d.sessions.setModel(session.id, null);
    assert.equal(reset.model, undefined);
    assert.equal(reset.activeModel, undefined);
  } finally {
    await done();
  }
});
