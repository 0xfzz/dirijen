/**
 * Durable retention: delta compaction must not change what a transcript shows,
 * and one busy session must never cost another its history.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentEvent, StreamItem } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { compactDeltaRuns } from '../src/store/delta-compaction.ts';
import { createStore, type Store } from '../src/store.ts';
import { project } from '../src/transcript.ts';
import { fcParams } from './setup-fc.ts';

const agent = (seq: number, sessionId: string, event: AgentEvent, turnId = 'turn_1'): StreamItem => ({
  stream: 'agent',
  seq,
  at: seq,
  sessionId,
  adapterId: 'synthetic',
  parentSessionId: null,
  turnId,
  event,
});

const delta = fc.record(
  {
    type: fc.constantFrom('text.delta' as const, 'thinking.delta' as const),
    text: fc.string({ maxLength: 6 }),
    agentId: fc.constantFrom('a', 'b'),
  },
  { requiredKeys: ['type', 'text'] },
);
const eventArb: fc.Arbitrary<AgentEvent> = fc.oneof(
  { weight: 6, arbitrary: delta },
  { weight: 1, arbitrary: fc.constant({ type: 'turn.started' as const }) },
  { weight: 1, arbitrary: fc.constant({ type: 'tool.call' as const, id: 't1', name: 'read' }) },
);

function applyRuns(items: readonly StreamItem[], maxChars: number): StreamItem[] {
  const runs = compactDeltaRuns(items, maxChars);
  const merged = new Map(runs.map((run) => [run.item.seq, run.item]));
  const absorbed = new Set(runs.flatMap((run) => run.absorbed));
  return items.filter((item) => !absorbed.has(item.seq)).map((item) => merged.get(item.seq) ?? item);
}

test('property: compaction is invisible to the projected transcript and idempotent', async () => {
  await fc.assert(
    fc.property(
      fc.array(fc.tuple(eventArb, fc.constantFrom('turn_1', 'turn_2')), { maxLength: 30 }),
      fc.integer({ min: 1, max: 20 }),
      (events, maxChars) => {
        const items = events.map(([event, turnId], index) => agent(index + 1, 's', event, turnId));
        const compacted = applyRuns(items, maxChars);
        assert.deepEqual(project(compacted), project(items));
        assert.deepEqual(applyRuns(compacted, maxChars), compacted);
        for (const item of compacted) {
          const event = item.event as { type: string; text?: string };
          const original = items[item.seq - 1]?.event as { text?: string };
          if (event.text !== original.text) assert.ok((event.text?.length ?? 0) <= maxChars);
        }
      },
    ),
    fcParams,
  );
});

async function withStore(retain: number, run: (open: () => Promise<Store>) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-retention-'));
  const ctx = createCtx({ quiet: true });
  try {
    await run(async () => {
      const store = createStore(ctx, { dir, retain });
      await store.load();
      return store;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a chatty session is trimmed on its own and leaves others intact across a restart', async () => {
  await withStore(100, async (open) => {
    const first = await open();
    let seq = 0;
    for (let i = 0; i < 3; i += 1) first.append(agent(++seq, 'quiet', { type: 'turn.started' }));
    // Deltas from alternating sub-agents cannot merge, so trimming has to act.
    for (let i = 0; i < 500; i += 1) {
      first.append(agent(++seq, 'chatty', { type: 'text.delta', text: 'x', agentId: i % 2 ? 'a' : 'b' }));
    }
    await first.close();

    const second = await open();
    const log = await second.readLog();
    assert.equal(log.filter((item) => item.sessionId === 'quiet').length, 3);
    assert.equal(log.filter((item) => item.sessionId === 'chatty').length, 100);
    await second.close();
  });
});

test('a finished turn is compacted, so a long reply keeps its whole text', async () => {
  await withStore(100, async (open) => {
    const first = await open();
    let seq = 0;
    for (let i = 0; i < 2_000; i += 1) first.append(agent(++seq, 's', { type: 'text.delta', text: 'y' }));
    first.append(agent(++seq, 's', { type: 'turn.completed', stopReason: 'end_turn' }));
    await first.close();

    const second = await open();
    const log = await second.readLog();
    assert.ok(log.length < 10, `expected the deltas to be merged, got ${log.length} rows`);
    const [message] = project(log);
    assert.equal(message?.blocks[0]?.type === 'text' ? message.blocks[0].text.length : 0, 2_000);
    assert.equal(second.compactedThrough?.(), 2_000);
    await second.close();
  });
});

const deletion = (seq: number, sessionId: string): StreamItem => ({
  stream: 'runtime',
  seq,
  at: seq,
  sessionId,
  event: { type: 'session.deleted', sessionId },
});

test('deleted sessions keep their history under one shared budget', async () => {
  await withStore(100, async (open) => {
    const store = await open();
    let seq = 0;
    store.append(agent(++seq, 'live', { type: 'turn.started' }));
    for (const id of ['first', 'second']) {
      for (let i = 0; i < 80; i += 1) store.append(agent(++seq, id, { type: 'turn.started' }));
      store.append(deletion(++seq, id));
    }
    const log = await store.readLog();
    const count = (id: string) => log.filter((item) => item.sessionId === id).length;
    assert.deepEqual([count('live'), count('first'), count('second')], [1, 19, 81]);
    await store.close();
  });
});
