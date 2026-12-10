/**
 * The DYNAMIC adapter registry.
 *
 * Core ships no harness, so the only way a harness arrives is `adapters.register`.
 * These tests pin the runtime half of that surface: registering after boot,
 * hot-replacing a wrapper without a restart (idle handles closed, model catalogue
 * invalidated), refusing to remove an adapter with a turn in flight, forcing that
 * removal, and the two runtime events a client listens for.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen, type Dirijen } from '@dirijen/core';
import { type AgentAdapter, defineAdapter, type Model } from '@dirijen/core/adapter';
import type { AgentEvent } from '../src/contract/events.ts';
import type { DirijenError } from '../src/core/errors.ts';

interface Stats {
  opened: number;
  closed: number;
  sends: string[];
}

interface AdapterOptions {
  id?: string;
  name?: string;
  description?: string;
  /** Each turn waits for its abort signal. */
  hold?: boolean;
  models?: Model[];
  /** Collect every opened handle so the test can assert on close(). */
  stats: Stats;
}

const baseAuth = {
  allowed: ['none'] as const,
  orchestratorConsumerOAuth: 'allowed' as const,
  requiresUnmodifiedBinary: false,
};

/** A long-lived synthetic harness: one handle, one turn at a time, fully counted. */
function syntheticAdapter(options: AdapterOptions): AgentAdapter {
  const { stats } = options;
  let waiter: (() => void) | null = null;
  const hold = (signal: AbortSignal | undefined): Promise<void> => {
    if (!options.hold) return Promise.resolve();
    return new Promise<void>((resolve) => {
      waiter = resolve;
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  };

  return defineAdapter({
    id: options.id ?? 'synthetic',
    name: options.name ?? 'Synthetic Harness',
    ...(options.description === undefined ? {} : { description: options.description }),
    tier: 'T1',
    auth: { ...baseAuth, allowed: [...baseAuth.allowed] },
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    probe: async () => ({ installed: true, binary: 'synthetic', version: '1', auth: { state: 'unknown' } }),
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      stats.opened += 1;
      return {
        nativeId: null,
        async *send(turn): AsyncIterable<AgentEvent> {
          stats.sends.push(turn.prompt);
          yield { type: 'turn.started' };
          await hold(turn.signal);
          if (turn.signal?.aborted) {
            yield { type: 'turn.completed', stopReason: 'cancelled' };
            return;
          }
          yield { type: 'text.delta', text: `echo: ${turn.prompt}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async interrupt() {
          waiter?.();
        },
        async close() {
          stats.closed += 1;
          waiter?.();
        },
      };
    },
    ...(options.models ? { models: async () => options.models?.slice() ?? [] } : {}),
  });
}

function countingStats(): Stats {
  return {
    opened: 0,
    closed: 0,
    sends: [],
  };
}

async function withRuntime(run: (dirijen: Dirijen) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-registry-'));
  const dirijen = await createDirijen({
    adapters: [],
    stateDir: join(dir, 'state'),
    interactive: false,
  });
  try {
    await run(dirijen);
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** The runtime items of the given types, read back from the persisted log. */
async function runtimeItems(dirijen: Dirijen, types: string[]) {
  const items = await dirijen.events.history({ types: types as never, includeRuntime: true });
  return items
    .filter((item) => item.stream === 'runtime')
    .map((item) => item.event as { type: string; adapterId?: string; source?: string });
}

test('register adds an adapter after boot and publishes adapter.registered', async () => {
  await withRuntime(async (dirijen) => {
    assert.deepEqual(await dirijen.adapters.list(), [], 'core ships no harness');

    await dirijen.adapters.register(syntheticAdapter({ stats: countingStats() }), {
      source: 'workspace',
    });

    const [info] = await dirijen.adapters.list();
    assert.equal(info?.id, 'synthetic');
    assert.equal(info?.source, 'workspace');
    assert.equal(info?.session.longLived, true);

    assert.deepEqual(
      (await runtimeItems(dirijen, ['adapter.registered'])).map((event) => [
        event.type,
        event.adapterId,
        event.source,
      ]),
      [['adapter.registered', 'synthetic', 'workspace']],
    );
  });
});

test('hot-replace keeps the id, adopts the declared source, and refreshes the model catalogue', async () => {
  await withRuntime(async (dirijen) => {
    const stats = countingStats();
    await dirijen.adapters.register(
      syntheticAdapter({ stats, name: 'First', models: [{ id: 'old-model', name: 'Old' }] }),
      { source: 'user' },
    );
    assert.deepEqual(
      (await dirijen.adapters.models('synthetic')).map((model) => model.id),
      ['old-model'],
    );

    await dirijen.adapters.register(
      syntheticAdapter({
        stats,
        name: 'Second',
        description: 'reloaded',
        models: [{ id: 'new-model', name: 'New' }],
      }),
    );

    const [info] = await dirijen.adapters.list();
    assert.equal(info?.id, 'synthetic', 'a replace keeps the id, not a second entry');
    assert.equal(info?.name, 'Second');
    assert.equal(info?.description, 'reloaded');
    assert.equal(info?.source, 'user', 'replacing without a source keeps the existing one');
    assert.deepEqual(
      (await dirijen.adapters.models('synthetic')).map((model) => model.id),
      ['new-model'],
      'a cached catalogue from the previous wrapper must not survive',
    );
  });
});

test('hot-replace closes idle handles so the next turn uses the new configuration', async () => {
  await withRuntime(async (dirijen) => {
    const first = countingStats();
    await dirijen.adapters.register(syntheticAdapter({ stats: first, name: 'First' }));

    const session = await dirijen.sessions.create({
      adapterId: 'synthetic',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(session.id, 'hello');
    assert.equal(first.sends.length, 1);
    assert.equal(first.closed, 0, 'the handle stays open between turns');

    const second = countingStats();
    await dirijen.adapters.register(syntheticAdapter({ stats: second, name: 'Second' }));
    assert.equal(first.closed, 1, 'the idle handle of the replaced wrapper is closed');

    await dirijen.sessions.prompt(session.id, 'again');
    assert.deepEqual(first.sends, ['hello']);
    assert.deepEqual(second.sends, ['again'], 'the next turn ran on the NEW wrapper');
  });
});

test('unregister refuses while a turn is in flight, then force-interrupts it', async () => {
  await withRuntime(async (dirijen) => {
    const stats = countingStats();
    await dirijen.adapters.register(syntheticAdapter({ stats, hold: true }));

    const session = await dirijen.sessions.create({
      adapterId: 'synthetic',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    const running = dirijen.sessions.prompt(session.id, 'long task', { await: false });
    while (stats.sends.length === 0) await new Promise((resolve) => setImmediate(resolve));

    await assert.rejects(
      () => dirijen.adapters.unregister('synthetic'),
      (error: DirijenError) => {
        assert.equal(error.code, 'INVALID_STATE');
        assert.match(error.message, /active sessions/);
        return true;
      },
    );
    assert.equal((await dirijen.adapters.list()).length, 1, 'a refused removal changes nothing');

    assert.equal(await dirijen.adapters.unregister('synthetic', { force: true }), true);
    await running.catch(() => undefined);

    assert.deepEqual(await dirijen.adapters.list(), []);
    assert.equal(stats.closed, 1, 'the running handle was closed, not leaked');
    assert.equal((await dirijen.sessions.get(session.id)).state, 'unknown');

    assert.deepEqual(
      (await runtimeItems(dirijen, ['adapter.unregistered'])).map((event) => [event.type, event.adapterId]),
      [['adapter.unregistered', 'synthetic']],
    );

    // The transcript is projected from the event log, so history survives removal.
    const messages = await dirijen.sessions.messages(session.id);
    assert.deepEqual(
      messages.map((message) => message.role),
      ['user'],
    );

    await assert.rejects(
      () => dirijen.sessions.prompt(session.id, 'after removal'),
      (error: DirijenError) => error.code === 'ADAPTER_NOT_FOUND',
    );
  });
});

test('unregistering an unknown adapter is a no-op that reports false', async () => {
  await withRuntime(async (dirijen) => {
    assert.equal(await dirijen.adapters.unregister('never-registered'), false);
  });
});

test('remove + re-register the same id is a supported runtime cycle', async () => {
  await withRuntime(async (dirijen) => {
    const stats = countingStats();
    await dirijen.adapters.register(syntheticAdapter({ stats, name: 'Cycle' }));
    assert.equal(await dirijen.adapters.unregister('cycle'), false, 'only the registered id is known');
    assert.equal(await dirijen.adapters.unregister('synthetic'), true);
    await dirijen.adapters.register(syntheticAdapter({ stats, name: 'Cycle again' }), { source: 'cli' });

    const [info] = await dirijen.adapters.list();
    assert.equal(info?.name, 'Cycle again');
    assert.equal(info?.source, 'cli');
  });
});
