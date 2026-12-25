/**
 * Turn ids are persisted (`turn_N`); restarting a runtime on an existing log
 * must continue the sequence instead of colliding with restored turns.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentAdapter, StreamItem } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  createTurnIdAllocator,
  formatTurnId,
  maxTurnSequence,
  parseTurnSequence,
} from '../src/sessions/session/turn-id.ts';

const echoAdapter = (): AgentAdapter =>
  defineAdapter({
    id: 'echo',
    name: 'Echo Harness',
    capabilities: { streaming: true },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: {
      structured: true,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    probe: async () => ({
      installed: true,
      binary: 'node',
      version: '1',
      auth: { state: 'unknown' },
    }),
    async *run(runOpts) {
      yield { type: 'text.delta', text: `echo:${runOpts.prompt}` };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });

test('turn-id helpers parse, format, allocate and scan persisted items', () => {
  assert.equal(parseTurnSequence('turn_1'), 1);
  assert.equal(parseTurnSequence('turn_42'), 42);
  assert.equal(parseTurnSequence('turn_0'), 0);
  assert.equal(parseTurnSequence('turn_x'), null);
  assert.equal(parseTurnSequence('other_1'), null);
  assert.equal(parseTurnSequence('turn_12abc'), null);
  assert.equal(parseTurnSequence(`turn_${'9'.repeat(20)}`), null);
  assert.equal(formatTurnId(7), 'turn_7');

  const allocator = createTurnIdAllocator(4);
  assert.equal(allocator.next(), 'turn_5');
  assert.equal(allocator.next(), 'turn_6');
  assert.equal(createTurnIdAllocator().next(), 'turn_1');

  const items: StreamItem[] = [
    {
      stream: 'runtime',
      seq: 1,
      at: 1,
      sessionId: 's1',
      event: { type: 'prompt.submitted', sessionId: 's1', turnId: 'turn_2', text: 'a' },
    },
    {
      stream: 'agent',
      seq: 2,
      at: 1,
      sessionId: 's1',
      adapterId: 'echo',
      parentSessionId: null,
      turnId: 'turn_3',
      event: { type: 'turn.started', turnId: 'native-1' },
    },
    {
      stream: 'runtime',
      seq: 3,
      at: 1,
      sessionId: 's1',
      event: { type: 'steer.sent', sessionId: 's1', turnId: 'turn_9', text: 'x' },
    },
    {
      stream: 'runtime',
      seq: 4,
      at: 1,
      sessionId: 's1',
      event: { type: 'session.state', sessionId: 's1', state: 'idle' },
    },
  ];
  assert.equal(maxTurnSequence(items), 9);
  assert.equal(maxTurnSequence([]), 0);
});

test('restarting two runtime instances on one log yields monotonically unique turn ids', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-turn-ids-'));
  const stateDir = join(dir, 'state');
  try {
    const first = await createDirijen({ adapters: [echoAdapter()], stateDir });
    let sessionId: string;
    try {
      const session = await first.sessions.create({ adapterId: 'echo', cwd: dir });
      sessionId = session.id;
      assert.equal((await first.sessions.prompt(sessionId, 'one')).id, 'turn_1');
      assert.equal((await first.sessions.prompt(sessionId, 'two')).id, 'turn_2');
      const turns = await first.events.history({
        sessionId,
        types: ['prompt.submitted'],
      });
      assert.deepEqual(
        turns.map((item) => (item.stream === 'runtime' ? item.event.type : null)),
        ['prompt.submitted', 'prompt.submitted'],
      );
    } finally {
      await first.close();
    }

    // A tiny bus window proves derivation comes from the persisted log tail,
    // not just from the retained in-memory bus mirror.
    const second = await createDirijen({ adapters: [echoAdapter()], stateDir, historyLimit: 1 });
    try {
      assert.deepEqual(
        (await second.sessions.list()).map((session) => session.id),
        [sessionId],
      );
      assert.equal((await second.sessions.prompt(sessionId, 'three')).id, 'turn_3');
      assert.equal((await second.sessions.prompt(sessionId, 'four')).id, 'turn_4');
    } finally {
      await second.close();
    }

    const third = await createDirijen({ adapters: [echoAdapter()], stateDir });
    try {
      const submitted = await third.events.history({
        sessionId,
        types: ['prompt.submitted'],
      });
      const ids = submitted
        .filter((item) => item.stream === 'runtime' && item.event.type === 'prompt.submitted')
        .map((item) =>
          item.stream === 'runtime' && item.event.type === 'prompt.submitted' ? item.event.turnId : '',
        );
      assert.deepEqual(ids, ['turn_1', 'turn_2', 'turn_3', 'turn_4']);
      assert.equal(new Set(ids).size, 4);

      const agentEvents = await third.events.agentHistory({ sessionId });
      const agentTurnIds = [
        ...new Set(agentEvents.map((event) => event.turnId).filter((id): id is string => id !== undefined)),
      ].sort();
      assert.deepEqual(agentTurnIds, ['turn_1', 'turn_2', 'turn_3', 'turn_4']);
    } finally {
      await third.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
