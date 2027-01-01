/**
 * A session knows its context window before its first turn: from the adapter's
 * model list, else from what an earlier turn on the same model reported.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AgentEvent, defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';

const adapter = defineAdapter({
  id: 'sizes',
  name: 'Sizes Harness',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  capabilities: { streaming: true },
  probe: async () => ({ installed: true, binary: 'sizes', version: '1', auth: { state: 'unknown' } }),
  models: async () => [{ id: 'listed', contextWindow: 5_000 }, { id: 'unlisted' }, { id: 'never-run' }],
  async *run() {
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  },
  async openSession() {
    return {
      nativeId: 'native-1',
      async *send() {
        yield { type: 'usage', contextTokens: 100, contextWindow: 9_000 } satisfies AgentEvent;
        yield { type: 'turn.completed', stopReason: 'end_turn' } satisfies AgentEvent;
      },
      async close() {},
    };
  },
});

test('a new session takes the listed window, else one the model already reported', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-window-seed-'));
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });
  const create = (model: string) =>
    d.sessions.create({ adapterId: 'sizes', cwd: '/workspace', onNoAnswer: 'deny', model });
  /** What a client sees after opening the session. */
  const windowOf = async (id: string) => {
    await d.sessions.prepare(id);
    return (await d.sessions.get(id)).usage?.contextWindow;
  };
  try {
    assert.equal(await windowOf((await create('listed')).id), 5_000);

    // Opened once while nothing knew this model's size.
    const old = await create('unlisted');
    assert.equal(await windowOf(old.id), undefined);
    const { updatedAt } = await d.sessions.get(old.id);
    await new Promise((resolve) => setTimeout(resolve, 5));

    const first = await create('unlisted');
    await d.sessions.prompt(first.id, 'one');

    assert.equal(await windowOf(old.id), 9_000);
    assert.equal((await d.sessions.get(old.id)).updatedAt, updatedAt, 'opening is not activity');
    assert.equal(await windowOf((await create('unlisted')).id), 9_000);
    assert.equal(await windowOf((await create('never-run')).id), undefined);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
