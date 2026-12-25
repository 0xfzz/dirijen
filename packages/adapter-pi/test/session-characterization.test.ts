/**
 * Characterization tests for the Pi long-lived session's turn lifecycle:
 * bootstrap announcement, manual compaction suppression, cancellation, and
 * stale aborted-turn fencing. These pin the facade behavior while the session
 * implementation is split into focused turn-state/channel/setup modules.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, AgentSession, RunOptions, SessionLaunch } from '@dirijen/protocol/adapter';
import { createPiAdapter } from '../src/index.ts';

const FAKE_PI = new URL('./harness/fake-pi.mjs', import.meta.url).pathname;

function launchOpts(cwd: string, env?: Record<string, string>): SessionLaunch {
  return {
    sessionId: 'ses-pi-characterization',
    cwd,
    ...(env === undefined ? {} : { env }),
  };
}

function turnOpts(cwd: string, prompt: string): RunOptions {
  return {
    sessionId: 'ses-pi-characterization',
    cwd,
    prompt,
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
  };
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

async function takeUntil(
  iterator: AsyncIterator<AgentEvent>,
  predicate: (event: AgentEvent) => boolean,
): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) return out;
    out.push(next.value);
    if (predicate(next.value)) return out;
  }
}

async function drain(iterator: AsyncIterator<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) return out;
    out.push(next.value);
  }
}

test('pi session — bootstrap announces once and send auto-announces once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-char-announce-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  let session: AgentSession | undefined;
  try {
    session = await adapter.openSession!(launchOpts(dir));
    const first = await session.bootstrap?.();
    assert.deepEqual(
      first?.map((event) => event.type),
      ['session.started', 'commands', 'config', 'usage'],
    );
    assert.deepEqual(await session.bootstrap?.(), []);

    const events = await collect(session.send(turnOpts(dir, 'hello')));
    assert.equal(events.filter((event) => event.type === 'session.started').length, 0);
    assert.equal(events[0]?.type, 'turn.started');
    assert.equal(events.at(-1)?.type, 'turn.completed');
    await session.close();
    session = undefined;

    session = await adapter.openSession!(launchOpts(dir));
    const autoFirst = await collect(session.send(turnOpts(dir, 'first')));
    assert.equal(autoFirst[0]?.type, 'session.started');
    assert.equal(
      autoFirst[0]?.type === 'session.started' ? autoFirst[0].sessionId : undefined,
      'pi-fake-session-1',
    );
    assert.equal(autoFirst.filter((event) => event.type === 'session.started').length, 1);
    const autoSecond = await collect(session.send(turnOpts(dir, 'second')));
    assert.equal(
      autoSecond.some((event) => event.type === 'session.started'),
      false,
    );
  } finally {
    await session?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi session — manual compact suppresses rpc compaction frames and yields one lifecycle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-char-compact-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  let session: AgentSession | undefined;
  try {
    session = await adapter.openSession!(launchOpts(dir));
    await session.bootstrap?.();

    const compacted = await collect(session.compact!());
    assert.deepEqual(compacted, [
      { type: 'compaction', status: 'started' },
      { type: 'compaction', status: 'completed', tokensBefore: 10_000, tokensAfter: 2_500 },
    ]);

    const slashCompact = await collect(session.send(turnOpts(dir, '/compact focus on auth')));
    assert.deepEqual(slashCompact, [
      { type: 'turn.started' },
      { type: 'compaction', status: 'started' },
      { type: 'compaction', status: 'completed', tokensBefore: 10_000, tokensAfter: 2_500 },
      { type: 'turn.completed', stopReason: 'end_turn' },
    ]);
  } finally {
    await session?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi session — interrupt cancels and stale abort settlement cannot complete the next turn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-char-stale-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  let session: AgentSession | undefined;
  try {
    session = await adapter.openSession!(
      launchOpts(dir, { ...process.env, PI_FAKE_ABORT_DELAY_MS: '150' } as Record<string, string>),
    );
    await session.bootstrap?.();

    const slowIterator = session.send(turnOpts(dir, '[slow]'))[Symbol.asyncIterator]();
    const slowPrefix = await takeUntil(
      slowIterator,
      (event) => event.type === 'text.delta' && event.text === 'working...',
    );
    assert.ok(slowPrefix.some((event) => event.type === 'turn.started'));

    const interrupting = session.interrupt!();
    const nextEvents = await collect(session.send(turnOpts(dir, 'hello after abort')));
    await interrupting;
    const slowSuffix = await drain(slowIterator);

    const slowEvents = [...slowPrefix, ...slowSuffix];
    const slowCompleted = slowEvents.filter((event) => event.type === 'turn.completed');
    assert.equal(slowCompleted.length, 1);
    assert.equal(
      slowCompleted[0]?.type === 'turn.completed' ? slowCompleted[0].stopReason : undefined,
      'cancelled',
    );

    assert.equal(
      nextEvents.some((event) => event.type === 'error'),
      false,
      'the next turn is neither rejected nor completed by the aborted turn settlement',
    );
    const nextText = nextEvents
      .filter((event) => event.type === 'text.delta')
      .map((event) => (event.type === 'text.delta' ? event.text : ''))
      .join('');
    assert.match(nextText, /echo:hello after abort\|/);
    const nextCompleted = nextEvents.filter((event) => event.type === 'turn.completed');
    assert.equal(nextCompleted.length, 1);
    assert.equal(
      nextCompleted[0]?.type === 'turn.completed' ? nextCompleted[0].stopReason : undefined,
      'end_turn',
    );
  } finally {
    await session?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('pi session — interrupt without an active turn is a no-op and steer requires a running turn', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-pi-char-idle-'));
  const adapter = createPiAdapter({ argv: ['node', FAKE_PI] });
  let session: AgentSession | undefined;
  try {
    session = await adapter.openSession!(launchOpts(dir));
    await session.bootstrap?.();
    await session.interrupt?.();
    await assert.rejects(
      session.steer!('nothing running'),
      (error: unknown) =>
        error instanceof Error &&
        (error as { code?: string }).code === 'INVALID_STATE' &&
        error.message.includes('no turn is running to steer'),
    );
  } finally {
    await session?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
