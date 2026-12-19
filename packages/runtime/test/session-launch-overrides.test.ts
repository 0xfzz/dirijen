/**
 * Per-session launch env/addDirs reach the adapter handle, stay memory-only,
 * and never land in persisted session rows or event payloads.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSqlDatabase } from '@dirijen/platform';
import type { AgentEvent, SessionLaunch } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '../src/runtime.ts';

const SECRET = 'drj_agent_SYNTHETIClaunchSecret123456';

test('per-session env/addDirs reach the adapter launch and are not persisted', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-launch-overrides-'));
  const observed: SessionLaunch[] = [];

  const adapter = defineAdapter({
    id: 'synthetic-launch',
    name: 'Synthetic Launch Harness',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    // no-policy refusal is bypassed by the explicit session policy below

    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch) {
      observed.push(launch);
      return {
        nativeId: 'synthetic-session',
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });

  const stateDir = join(dir, 'state');
  const dirijen = await createDirijen({ adapters: [adapter], stateDir });
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'synthetic-launch',
      cwd: dir,
      onNoAnswer: 'deny',
      env: { DIRIJEN_AGENT_TOKEN: SECRET },
      addDirs: ['/workspace/extra'],
    });
    await dirijen.sessions.prompt(session.id, 'hello');

    assert.equal(observed.length, 1);
    assert.equal(observed[0]?.env?.['DIRIJEN_AGENT_TOKEN'], SECRET);
    assert.deepEqual(observed[0]?.addDirs, ['/workspace/extra']);
  } finally {
    await dirijen.close();
  }

  const db = openSqlDatabase(join(stateDir, 'dirijen.db'), { readonly: true });
  try {
    const sessionRow = db.prepare('SELECT data_json FROM core_sessions WHERE id = ?').get('ses_1') as
      | { data_json: string }
      | undefined;
    assert.ok(sessionRow !== undefined, 'session row exists');
    assert.ok(!sessionRow.data_json.includes(SECRET), 'secret never persisted in session row');
    assert.ok(!sessionRow.data_json.includes('/workspace/extra'), 'addDirs never persisted');

    const events = db.prepare('SELECT data_json FROM core_events').all() as Array<{
      data_json: string;
    }>;
    assert.ok(events.length > 0, 'events were recorded');
    for (const row of events) {
      assert.ok(!row.data_json.includes(SECRET), 'secret never emitted on the event stream');
    }
  } finally {
    db.close();
  }

  // Re-open runtime with a dynamic launchOverrides provider (simulating restart or attach)
  const observedAfterRestart: SessionLaunch[] = [];
  const adapterAfterRestart = defineAdapter({
    id: 'synthetic-launch',
    name: 'Synthetic Launch Harness',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch) {
      observedAfterRestart.push(launch);
      return {
        nativeId: 'synthetic-session',
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });

  const rehydratedToken = 'drj_agent_SYNTHETICrehydrated123456';
  const dirijen2 = await createDirijen({
    adapters: [adapterAfterRestart],
    stateDir,
    launchOverrides: (sessionId) =>
      sessionId === 'ses_1' ? { env: { DIRIJEN_AGENT_TOKEN: rehydratedToken } } : undefined,
  });
  try {
    await dirijen2.sessions.prompt('ses_1', 'follow up');
    assert.equal(observedAfterRestart.length, 1);
    assert.equal(observedAfterRestart[0]?.env?.['DIRIJEN_AGENT_TOKEN'], rehydratedToken);
  } finally {
    await dirijen2.close();
    await rm(dir, { recursive: true, force: true });
  }
});
