/**
 * Read-only runtime contract: every mutator is a no-op or documented rejection,
 * reads still work while the owning runtime holds the state lock, and no
 * mutator invokes an adapter, changes in-memory session/request state, or
 * publishes a bus item.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentAdapter } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen, createDirijenReadOnly } from '@dirijen/runtime';

interface CallCounts {
  probe: number;
  run: number;
  login: number;
  inspect: number;
  install: number;
  native: number;
  commands: number;
  mcp: number;
  quota: number;
  models: number;
}

const zeroCalls = (): CallCounts => ({
  probe: 0,
  run: 0,
  login: 0,
  inspect: 0,
  install: 0,
  native: 0,
  commands: 0,
  mcp: 0,
  quota: 0,
  models: 0,
});

const makeAdapter = (id: string, stats: CallCounts, opts: { ask?: boolean } = {}): AgentAdapter =>
  defineAdapter({
    id,
    name: 'Synthetic Harness',
    capabilities: {
      streaming: true,
      resume: true,
      fork: true,
      rollback: true,
      compact: true,
      config: true,
      shell: true,
      tasks: true,
      modes: true,
      effort: true,
    },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: {
      structured: true,
      kinds: ['permission'],
      outcomes: ['selected', 'approved', 'rejected', 'cancelled', 'timed_out', 'deferred'],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    probe: async () => {
      stats.probe += 1;
      return { installed: true, binary: 'node', version: '1', auth: { state: 'unknown' } };
    },
    login: async () => {
      stats.login += 1;
      return { ok: true, detail: 'signed in' };
    },
    inspectIntegrations: async () => {
      stats.inspect += 1;
      return [];
    },
    installIntegration: async ({ target }) => {
      stats.install += 1;
      return {
        id: target.id,
        kind: target.kind,
        installed: true,
        supported: true,
      };
    },
    listNativeSessions: async () => {
      stats.native += 1;
      return [];
    },
    listCommands: async () => {
      stats.commands += 1;
      return [];
    },
    listMcpServers: async () => {
      stats.mcp += 1;
      return [];
    },
    quota: async () => {
      stats.quota += 1;
      return [];
    },
    models: async () => {
      stats.models += 1;
      return [];
    },
    async *run(runOpts) {
      stats.run += 1;
      if (opts.ask === true) {
        await runOpts.attention?.onRequest?.({
          kind: 'permission',
          behaviour: 'turn-ending',
          title: 'Approve?',
          canDefer: false,
          options: [{ id: 'allow', kind: 'allow_once', label: 'Allow' }],
        });
      }
      yield { type: 'text.delta', text: `ok:${id}` };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });

const expectReadOnlyRejection = async (action: () => Promise<unknown>): Promise<void> => {
  await assert.rejects(action, (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'INVALID_STATE');
    assert.match(String((error as Error).message), /read-only/);
    return true;
  });
};

test('read-only runtime: reads work while the owner holds the lock; mutators have no effects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-readonly-'));
  const owner = await createDirijen({
    adapters: [makeAdapter('synthetic', zeroCalls(), { ask: true })],
    stateDir: dir,
    interactive: true,
  });
  try {
    const session = await owner.sessions.create({ adapterId: 'synthetic', cwd: dir });
    await owner.sessions.prompt(session.id, 'hello');

    const ownerSessionBefore = JSON.stringify(await owner.sessions.get(session.id));
    assert.equal(JSON.parse(ownerSessionBefore).state, 'blocked');
    const ownerSeqBeforeObserver = await owner.events.lastSeq(session.id);

    const roCalls = zeroCalls();
    const roAdapter = makeAdapter('tracked', roCalls);
    const ro = await createDirijenReadOnly({
      adapters: [roAdapter],
      stateDir: dir,
      interactive: true,
    });
    try {
      // Constructor registration and startup must not invoke adapter code,
      // run recovery (which would clear pending attention / rewrite state), or
      // publish anything.
      assert.deepEqual(roCalls, zeroCalls());
      assert.equal(JSON.stringify(await ro.sessions.get(session.id)), ownerSessionBefore);
      assert.equal(await ro.events.lastSeq(session.id), ownerSeqBeforeObserver);

      // Reads against the owner's live state.
      const readSession = await ro.sessions.get(session.id);
      assert.equal(readSession.id, session.id);
      assert.equal((await ro.sessions.list()).length, 1);
      assert.ok((await ro.sessions.messages(session.id)).length >= 1);
      assert.ok(Array.isArray(await ro.sessions.search({ q: 'hello' })));
      assert.equal((await ro.sessions.recall(session.id)).sessionId, session.id);
      assert.ok((await ro.sessions.snapshot(session.id)).headSeq > 0);
      assert.deepEqual(
        (await ro.policy.explain({ sessionId: session.id, tool: 'bash' })).action,
        'reject_once',
      );
      assert.ok((await ro.events.history({ sessionId: session.id })).length > 0);
      assert.ok((await ro.events.lastSeq(session.id)) > 0);
      assert.ok((await ro.adapters.list()).some((adapter) => adapter.id === 'tracked'));
      assert.equal((await ro.adapters.refresh('tracked')).probe, null);
      assert.deepEqual(await ro.adapters.quota('tracked'), []);

      const pendingBefore = await ro.attention.list({ sessionId: session.id });
      assert.equal(pendingBefore.length, 1);
      const request = pendingBefore[0]!;

      const baseline = {
        lastSeq: await ro.events.lastSeq(session.id),
        historyLength: (await ro.events.history()).length,
        session: JSON.stringify(await ro.sessions.get(session.id)),
        sessions: (await ro.sessions.list()).map((entry) => entry.id),
        attention: (await ro.attention.list()).map((entry) => entry.id),
        ownerSeq: await owner.events.lastSeq(session.id),
        ownerHistoryLength: (await owner.events.history()).length,
      };

      // Operations that must create new state are documented rejections.
      await expectReadOnlyRejection(() => ro.sessions.create({ adapterId: 'tracked', cwd: dir }));
      await expectReadOnlyRejection(() => ro.sessions.prompt(session.id, 'nope'));
      await expectReadOnlyRejection(() => ro.sessions.fork(session.id));
      await expectReadOnlyRejection(() => ro.sessions.importNative('tracked', 'native-1', { cwd: dir }));
      await expectReadOnlyRejection(() => ro.sessions.resumeLatest());

      // Safe no-ops return without mutating store, memory, policy or adapters.
      assert.equal(
        await ro.attention.answer(session.id, request.id, request.generation, { type: 'approved' }),
        'not_supported',
      );
      ro.policy.add([{ match: { sessionId: session.id }, action: 'allow_always' }]);
      assert.equal((await ro.policy.explain({ sessionId: session.id, tool: 'bash' })).action, 'reject_once');

      await ro.adapters.register(makeAdapter('added', zeroCalls()));
      assert.equal(
        (await ro.adapters.list()).some((entry) => entry.id === 'added'),
        false,
      );
      assert.equal(await ro.adapters.unregister('tracked'), false);
      assert.equal(
        (await ro.adapters.list()).some((entry) => entry.id === 'tracked'),
        true,
      );
      assert.deepEqual(await ro.adapters.login('tracked'), {
        ok: false,
        detail: 'runtime is read-only',
      });
      assert.deepEqual(
        await ro.adapters.installIntegration('tracked', {
          target: { id: 'skill-1', kind: 'skill', name: 'demo', title: 'Demo' },
        }),
        {
          id: 'skill-1',
          kind: 'skill',
          installed: false,
          supported: false,
          detail: 'runtime is read-only',
        },
      );

      const unchanged = await ro.sessions.setModel(session.id, 'other-model');
      assert.equal(unchanged.model, undefined);
      assert.equal((await ro.sessions.setMode(session.id, 'plan')).permissionMode, undefined);
      assert.equal((await ro.sessions.setEffort(session.id, 'high')).effort, undefined);
      assert.equal((await ro.sessions.setConfig(session.id, 'unknown-option', 'value')).id, session.id);
      assert.equal((await ro.sessions.prepare(session.id, { warmup: true })).id, session.id);
      assert.equal((await ro.sessions.resume(session.id)).generation, readSession.generation);
      assert.deepEqual(await ro.sessions.compact(session.id), { status: 'unknown' });
      assert.equal((await ro.sessions.rebuildRecallIndex()).sessions, 1);

      await ro.sessions.interrupt(session.id);
      await ro.sessions.steer(session.id, 'nope');
      await ro.sessions.rollback(session.id, 'turn_1');
      await ro.sessions.shell(session.id, 'echo no');
      await ro.sessions.stopTask(session.id, 'task-1');
      await ro.sessions.delete(session.id);
      await ro.sessions.close(session.id);

      // In-memory state, pending attention, policy and the event log are intact
      // in both observer and owner, and no adapter method was called.
      assert.equal(await ro.events.lastSeq(session.id), baseline.lastSeq);
      assert.equal((await ro.events.history()).length, baseline.historyLength);
      assert.equal(JSON.stringify(await ro.sessions.get(session.id)), baseline.session);
      assert.deepEqual(
        (await ro.sessions.list()).map((entry) => entry.id),
        baseline.sessions,
      );
      assert.deepEqual(
        (await ro.attention.list()).map((entry) => entry.id),
        baseline.attention,
      );
      assert.equal(await owner.events.lastSeq(session.id), baseline.ownerSeq);
      assert.equal((await owner.events.history()).length, baseline.ownerHistoryLength);
      assert.equal((await owner.sessions.get(session.id)).pendingAttention.length, 1);
      assert.deepEqual(roCalls, zeroCalls());
    } finally {
      await ro.close();
    }

    // Closing the observer does not touch the owner's state or pending request.
    assert.equal((await owner.sessions.get(session.id)).pendingAttention.length, 1);
    assert.equal((await owner.attention.list({ sessionId: session.id })).length, 1);
  } finally {
    await owner.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('writable runtime still creates sessions, runs turns, mutates policy and registers adapters', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-writable-'));
  const calls = zeroCalls();
  const runtime = await createDirijen({
    adapters: [makeAdapter('synthetic', calls)],
    stateDir: dir,
  });
  try {
    const session = await runtime.sessions.create({ adapterId: 'synthetic', cwd: dir });
    const turn = await runtime.sessions.prompt(session.id, 'hello');
    assert.equal(turn.id, 'turn_1');
    assert.equal(turn.text, 'ok:synthetic');

    runtime.policy.add([{ match: { tool: 'bash' }, action: 'allow_once' }]);
    assert.equal((await runtime.policy.explain({ tool: 'bash' })).action, 'allow_once');

    const extraCalls = zeroCalls();
    await runtime.adapters.register(makeAdapter('extra', extraCalls));
    assert.ok((await runtime.adapters.list()).some((entry) => entry.id === 'extra'));
    assert.equal(calls.run, 1);
  } finally {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  }
});
