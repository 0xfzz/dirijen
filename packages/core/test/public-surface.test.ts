/**
 * Interface B — the public surface, exercised through `createDirijen`.
 *
 * The session-level behaviour is covered against `createSessions` directly
 * (test/features.test.ts). This file proves the WIRING: that every new
 * operation is reachable by the name a consumer imports, because a typo in
 * `runtime.ts` would otherwise be invisible to the whole suite.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/core';
import type { Capabilities } from '@dirijen/core/adapter';
import { defineAdapter } from '@dirijen/core/adapter';
import type { DirijenError } from '../src/core/errors.ts';

/**
 * A harness that says everything a session can learn and nothing it cannot —
 * no process, no fixtures, so this file tests the surface only.
 */
const scripted = (capabilities: Partial<Capabilities>) =>
  defineAdapter({
    id: 'scripted',
    name: 'Scripted Harness',
    capabilities,
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    probe: async () => ({
      installed: true,
      binary: 'node',
      version: '1',
      auth: { state: 'unknown' },
    }),
    async *run(opts) {
      yield { type: 'session.started', sessionId: `native-${opts.sessionId}` };
      yield { type: 'commands', commands: [{ name: 'deploy', description: 'Ship it' }] };
      yield { type: 'session.info', title: 'titled by the harness' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    resumeArgv: (id) => ['node', 'scripted-harness', '--resume', id],
  });

test('B — commands, fork, setMode and resumeLatest are reachable by name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-b-'));
  const d = await createDirijen({
    adapters: [scripted({ resume: true, commands: true, fork: true, modes: true })],
    stateDir: join(dir, 'state'),
  });
  try {
    const session = await d.sessions.create({
      adapterId: 'scripted',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(session.id, 'hello');

    assert.deepEqual(await d.sessions.commands(session.id), [{ name: 'deploy', description: 'Ship it' }]);

    // The harness's own title wins over anything we were handed, and survives
    // the public read.
    assert.equal((await d.sessions.get(session.id)).title, 'titled by the harness');

    const branched = await d.sessions.fork(session.id);
    assert.equal(branched.parentSessionId, session.id, 'lineage is recorded');
    assert.equal(branched.forkFrom, `native-${session.id}`, 'the branch is pending');

    assert.equal((await d.sessions.setMode(session.id, 'plan')).permissionMode, 'plan');

    const resumed = await d.sessions.resumeLatest();
    assert.ok((await d.sessions.list()).some((s) => s.id === resumed.id));
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('B — adapters.login refuses an adapter that has no login flow', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-b-'));
  const d = await createDirijen({ adapters: [scripted({})], stateDir: join(dir, 'state') });
  try {
    await assert.rejects(
      d.adapters.login('scripted'),
      (error: unknown) => (error as DirijenError).code === 'INVALID_STATE',
    );
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
