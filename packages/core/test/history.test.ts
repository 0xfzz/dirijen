/**
 * `events.history()` — the replay half of the event stream.
 *
 * It used to return agent events only, so a reconnecting client could rebuild the
 * conversation but not the session: `session.state` and `prompt.submitted` were
 * live-only. Now history replays the SAME items `subscribe` yields, through the
 * same predicate, so backfill and live join with no gap and no translation.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { createDirijen, type Dirijen } from '@dirijen/core';
import type { AdapterSpec } from '@dirijen/core/adapter';
import { fakeSpec } from './helpers.ts';

async function boot(t: TestContext): Promise<Dirijen> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-history-'));
  const specs: AdapterSpec[] = [fakeSpec()];
  const dirijen = await createDirijen({ stateDir: dir, adapterSpecs: specs });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  return dirijen;
}

/** One finished turn, which is the log every test here reads back. */
async function oneTurn(dirijen: Dirijen): Promise<string> {
  const session = await dirijen.sessions.create({
    adapterId: 'fake',
    cwd: process.cwd(),
    onNoAnswer: 'allow_once',
  });
  await dirijen.sessions.prompt(session.id, 'hello');
  return session.id;
}

test('history replays the whole log, not just agent events', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  const items = await dirijen.events.history({ sessionId });
  const streams = new Set(items.map((i) => i.stream));
  assert.deepEqual([...streams].sort(), ['agent', 'runtime'], 'both streams are in the log');

  const runtimeTypes = new Set(items.flatMap((i) => (i.stream === 'runtime' ? [i.event.type] : [])));
  // These are exactly what a UI needs to rebuild the SESSION, and they used to be
  // unreplayable.
  assert.ok(runtimeTypes.has('session.created'));
  assert.ok(runtimeTypes.has('prompt.submitted'));
  assert.ok(runtimeTypes.has('session.state'));

  assert.ok(
    items.every((i) => i.sessionId === sessionId),
    'a sessionId filter excludes only unscoped runtime items',
  );
});

test('seq is strictly increasing, so a consumer can page on it', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  const seqs = (await dirijen.events.history({ sessionId })).map((i) => i.seq);
  assert.ok(seqs.length > 2);
  assert.ok(
    seqs.every((v, i) => i === 0 || v > (seqs[i - 1] as number)),
    'ordered and unique',
  );
});

test('since backfills contiguously — no gap, no duplicate', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  const all = await dirijen.events.history({ sessionId });
  const middle = all[Math.floor(all.length / 2)];
  assert.ok(middle);

  const back = await dirijen.events.history({ sessionId, since: middle.seq });
  assert.ok(back.length > 0);
  assert.ok(
    back.every((i) => i.seq > middle.seq),
    'since is exclusive',
  );

  // The backfill must equal the tail of a full read exactly. This is the join a
  // reconnecting client performs: history(since) then subscribe(since).
  assert.deepEqual(
    back.map((i) => i.seq),
    all.filter((i) => i.seq > middle.seq).map((i) => i.seq),
  );
});

test('includeRuntime: false yields agent items only', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  const agentOnly = await dirijen.events.history({ sessionId, includeRuntime: false });
  const everything = await dirijen.events.history({ sessionId });
  assert.ok(agentOnly.length > 0);
  assert.ok(agentOnly.every((i) => i.stream === 'agent'));
  assert.ok(agentOnly.length < everything.length, 'and it really filtered something');
});

test('a types filter selects across both streams, with no runtime leak', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  // The bug this pins: `types` was checked only inside the agent branch, so every
  // runtime item passed a types filter — invisible while history() dropped runtime
  // items, and a leak the moment it stopped.
  const turnEnds = await dirijen.events.history({ sessionId, types: ['turn.completed'] });
  assert.ok(turnEnds.length >= 1);
  assert.ok(turnEnds.every((i) => i.stream === 'agent' && i.event.type === 'turn.completed'));

  const states = await dirijen.events.history({ sessionId, types: ['session.state'] });
  assert.ok(states.length >= 1, 'a runtime type is selectable too');
  assert.ok(states.every((i) => i.stream === 'runtime'));
});

test('agentHistory is the flat convenience over the same replay', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  const flat = await dirijen.events.agentHistory({ sessionId });
  const agentItems = await dirijen.events.history({ sessionId, includeRuntime: false });
  assert.equal(flat.length, agentItems.length, 'same count as the agent items');

  const first = flat[0];
  assert.ok(first);
  assert.equal(first.sessionId, sessionId);
  assert.equal(first.adapterId, 'fake');
  assert.equal(typeof first.seq, 'number');
  assert.equal(typeof first.at, 'number');
  assert.ok('type' in first, 'an AgentEvent is flattened in, not nested');
});

test('the adapterId filter applies to agent items', async (t) => {
  const dirijen = await boot(t);
  const sessionId = await oneTurn(dirijen);

  const wrong = await dirijen.events.history({
    sessionId,
    adapterId: 'nope',
    includeRuntime: false,
  });
  assert.deepEqual(wrong, []);

  const right = await dirijen.events.history({
    sessionId,
    adapterId: 'fake',
    includeRuntime: false,
  });
  assert.ok(right.length > 0);
});
