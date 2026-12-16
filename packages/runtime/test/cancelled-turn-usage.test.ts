/**
 * A cancelled turn must not reset the context meter. Harnesses commonly end an
 * abort with their default/zero usage; that report is not a measurement of the
 * conversation, unlike the live `usage` frames emitted before the abort.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AgentEvent, defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';

type FinalReport = { stopReason: string; usage?: Record<string, unknown> };

function harness(final: FinalReport) {
  const adapter = defineAdapter({
    id: 'aborting',
    name: 'Aborting Harness',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true },
    probe: async () => ({
      installed: true,
      binary: 'aborting',
      version: '1',
      auth: { state: 'unknown' },
    }),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'native-1',
        async *send() {
          yield { type: 'usage', contextTokens: 40_000, contextWindow: 100_000 } satisfies AgentEvent;
          yield {
            type: 'turn.completed',
            ...final,
          } satisfies AgentEvent;
        },
        async close() {},
      };
    },
  });
  return adapter;
}

async function readUsage(final: FinalReport) {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-abort-usage-'));
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [harness(final)] });
  try {
    const session = await d.sessions.create({
      adapterId: 'aborting',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(session.id, 'one');
    return (await d.sessions.get(session.id)).usage;
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('a normal turn still records its final usage report', async () => {
  const usage = await readUsage({
    stopReason: 'end_turn',
    usage: { contextTokens: 90_000, contextWindow: 100_000 },
  });
  assert.equal(usage?.contextTokens, 90_000);
  assert.equal(usage?.contextWindow, 100_000);
});

test('a cancelled turn keeps the live reading instead of its zero report', async () => {
  const usage = await readUsage({
    stopReason: 'cancelled',
    usage: { contextTokens: 0, contextWindow: 100_000 },
  });
  assert.equal(usage?.contextTokens, 40_000);
  assert.equal(usage?.contextWindow, 100_000);
});
