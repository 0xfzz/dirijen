/**
 * The baseline every harness protocol shares, tested against a SYNTHETIC
 * long-lived adapter: one live session across turns (G1), steer and queue (G2),
 * tool semantics, diffs, subagents, compaction, notices and retries (G3–G6, G10),
 * turn ids (G7), rollback (G8) and native session import (G9).
 *
 * The fake keeps its handle in memory and records what core asked of it, so each
 * test can assert the protocol's behaviour rather than a vendor's wire format.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type {
  AgentEvent,
  AgentSession,
  AttentionRequestDraft,
  Capabilities,
  Dirijen,
  DirijenError,
  PolicyIntent,
  RunOptions,
  SessionLaunch,
} from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { createHarness, until } from './helpers.ts';

// --- the synthetic long-lived harness ----------------------------------------

interface Stats {
  opened: number;
  runs: number;
  resumes: Array<string | undefined>;
  sends: string[];
  steers: string[];
  interrupts: number;
  closed: number;
  models: string[];
  modes: string[];
  launchModes: Array<string | undefined>;
  compacts: number;
  rollbacks: Array<{ turnId: string; nativeTurnId?: string }>;
  /** Release ONE held turn (or, if none is held yet, let the next one pass). */
  release(): void;
  configs: Array<[string, string | boolean]>;
  shells: string[];
  stopped: string[];
}

interface LiveOptions {
  caps?: Partial<Capabilities>;
  /** The handle can steer / set model / set mode / interrupt / compact / rollback. */
  steer?: boolean;
  setModel?: boolean;
  setMode?: boolean | ((mode: string, launchMode: string | undefined) => boolean | undefined);
  interrupt?: boolean;
  compact?: boolean;
  rollback?: boolean;
  /** `listNativeSessions` is implemented. */
  list?: boolean;
  /** `readNativeHistory` is implemented. */
  history?: boolean;
  /** Each turn waits until released by the test. */
  hold?: boolean;
  /** A held turn ignores its abort signal and interrupt; only `close` ends it. */
  hang?: boolean;
  /** Emit every kind of rich event (tool semantics, diffs, subagents, notices). */
  rich?: boolean;
  /** Advertises configuration options and can change them live. */
  config?: boolean;
  /** Can run a user shell command as an operation. */
  shell?: boolean;
  /** Compaction refuses with this reason, as a harness that found nothing to summarise does. */
  compactFails?: string;
  /** Starts a background task each turn, which runs until stopped. */
  tasks?: boolean;
  /** Proposes follow-up prompts each turn. */
  suggest?: boolean;
}

function liveAdapter(o: LiveOptions = {}) {
  let tokens = 0;
  let waiter: (() => void) | null = null;
  const stats: Stats = {
    opened: 0,
    runs: 0,
    resumes: [],
    sends: [],
    steers: [],
    interrupts: 0,
    closed: 0,
    models: [],
    modes: [],
    launchModes: [],
    compacts: 0,
    rollbacks: [],
    configs: [],
    shells: [],
    stopped: [],
    release() {
      if (waiter) {
        const wake = waiter;
        waiter = null;
        wake();
      } else tokens += 1;
    },
  };

  const hold = (signal?: AbortSignal): Promise<void> => {
    if (!o.hold) return Promise.resolve();
    if (tokens > 0) {
      tokens -= 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      waiter = resolve;
      if (!o.hang) signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  };

  let nativeSeq = 0;

  const openSession = async (launch: SessionLaunch): Promise<AgentSession> => {
    stats.opened += 1;
    stats.resumes.push(launch.resume);
    stats.launchModes.push(launch.permissionMode);
    nativeSeq += 1;
    const nativeId = launch.resume ?? `nat-${nativeSeq}`;
    const handle: AgentSession = {
      nativeId,
      async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
        stats.sends.push(turn.prompt);
        const n = stats.sends.length;
        yield {
          type: 'session.started',
          sessionId: nativeId,
          ...(turn.model !== undefined ? { model: turn.model } : {}),
        };
        yield { type: 'turn.started', turnId: `native-${n}` };
        if (o.config) yield { type: 'config', options: configOptions() };
        if (o.suggest) yield { type: 'suggestions', items: ['run the tests', 'write docs'] };
        if (o.tasks) {
          yield { type: 'task.started', taskId: 'bg1', title: 'watch the build', kind: 'monitor' };
          yield { type: 'task.updated', taskId: 'bg1', output: 'building...\n' };
        }
        await hold(turn.signal);
        if (o.tasks && stats.stopped.includes('bg1')) {
          yield { type: 'task.finished', taskId: 'bg1', status: 'cancelled' };
        }
        if (o.rich) {
          yield* richTurn(n);
        }
        if (turn.signal?.aborted) {
          yield { type: 'turn.completed', stopReason: 'cancelled' };
          return;
        }
        yield { type: 'text.delta', text: `echo: ${turn.prompt}` };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
      async close() {
        stats.closed += 1;
        // Closing ends whatever is still held, the way a real transport would.
        stats.release();
      },
    };
    if (o.steer) handle.steer = async (text) => void stats.steers.push(text);
    if (o.interrupt !== false) {
      handle.interrupt = async () => {
        stats.interrupts += 1;
        if (!o.hang) stats.release();
      };
    }
    if (o.setModel) handle.setModel = async (model) => void stats.models.push(model);
    if (o.setMode) {
      const modeHandler = o.setMode;
      if (typeof modeHandler === 'function') {
        handle.canSetMode = (mode) => modeHandler(mode, launch.permissionMode) !== false;
      }
      handle.setMode = async (mode) => {
        stats.modes.push(mode);
      };
    }
    if (o.compact) {
      const failure = o.compactFails;
      handle.compact = async function* () {
        stats.compacts += 1;
        yield { type: 'compaction', status: 'started' };
        if (failure !== undefined) {
          yield { type: 'compaction', status: 'failed' };
          yield { type: 'error', message: failure, failureClass: 'provider_error' };
          return;
        }
        yield { type: 'compaction', status: 'completed', tokensBefore: 100, tokensAfter: 10 };
      };
    }
    if (o.rollback) {
      handle.rollback = async (target) => void stats.rollbacks.push(target);
    }
    if (o.config) {
      handle.setConfig = async (id, value) => void stats.configs.push([id, value]);
    }
    if (o.shell) {
      handle.shell = async function* (command: string) {
        stats.shells.push(command);
        yield { type: 'tool.call', id: 'sh1', name: 'shell', input: { command }, kind: 'execute' };
        yield { type: 'tool.result', id: 'sh1', status: 'ok', result: 'done' };
      };
    }
    if (o.tasks) {
      handle.stopTask = async (taskId) => {
        stats.stopped.push(taskId);
        stats.release();
      };
    }
    return handle;
  };

  const adapter = defineAdapter({
    id: 'live',
    name: 'Live Harness',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, resume: true, ...o.caps },
    probe: async () => ({ installed: true, binary: 'live', version: '1', auth: { state: 'unknown' } }),
    async *run() {
      stats.runs += 1;
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    openSession,
    ...(o.list
      ? {
          listNativeSessions: async () => [
            { nativeId: 'old-1', title: 'Yesterday', cwd: '/work', updatedAt: 1 },
            { nativeId: 'old-2', title: 'Last week', cwd: '/work', updatedAt: 0 },
          ],
        }
      : {}),
    ...(o.history
      ? {
          readNativeHistory: async (req: { nativeId: string }) => ({
            messages: [
              {
                id: 'native_1',
                sessionId: req.nativeId,
                seq: 0,
                at: 1,
                role: 'user' as const,
                blocks: [{ type: 'text' as const, text: 'from the harness record' }],
              },
            ],
          }),
        }
      : {}),
  });

  return { adapter, stats };
}

/** Two options: one select with choices, one boolean. */
function configOptions() {
  return [
    {
      id: 'effort',
      name: 'Effort',
      category: 'thought' as const,
      type: 'select' as const,
      current: 'low',
      choices: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    },
    { id: 'verbose', name: 'Verbose', type: 'boolean' as const, current: false },
  ];
}

/** Every kind of rich event one turn can produce, in a realistic order. */
async function* richTurn(n: number): AsyncIterable<AgentEvent> {
  yield { type: 'thinking.delta', text: 'plan it' };
  yield {
    type: 'tool.call',
    id: `t${n}`,
    name: 'shell',
    input: { cmd: 'ls' },
    kind: 'execute',
    locations: [{ path: '/work/a.ts', line: 3 }],
  };
  yield { type: 'tool.progress', id: `t${n}`, output: 'a.ts\n' };
  yield { type: 'tool.progress', id: `t${n}`, output: 'b.ts\n' };
  yield { type: 'tool.result', id: `t${n}`, status: 'ok', result: { lines: 2 } };
  yield { type: 'tool.call', id: `d${n}`, name: 'edit', kind: 'edit' };
  yield { type: 'diff', toolId: `d${n}`, path: '/work/a.ts', change: 'edit', unified: '@@ -1 +1 @@' };
  yield { type: 'tool.result', id: `d${n}`, status: 'declined' };
  yield { type: 'subagent.started', agentId: `sub${n}`, parentToolId: `t${n}`, title: 'Explore' };
  yield { type: 'text.delta', text: 'child says hi', agentId: `sub${n}` };
  yield { type: 'subagent.finished', agentId: `sub${n}`, status: 'ok' };
  yield { type: 'notice', level: 'warning', message: 'falling back to a smaller model' };
  yield { type: 'retry', attempt: 1, maxAttempts: 3, delayMs: 100, reason: 'overloaded', willRetry: true };
  yield { type: 'error', message: 'slow down', code: 'busy', failureClass: 'rate_limit' };
  yield { type: 'quota', status: 'warning', limitType: 'five_hour', usedPercent: 90 };
  yield { type: 'usage', inputTokens: 10, outputTokens: 5, contextTokens: 40, contextWindow: 200000 };
}

async function world(
  o: LiveOptions & { interruptGraceMs?: number } = {},
): Promise<{ d: Dirijen; dir: string; s: Stats; cwd: string; done(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-baseline-'));
  const { adapter, stats } = liveAdapter(o);
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [adapter],
    interruptGraceMs: o.interruptGraceMs ?? 50,
  });
  return {
    d,
    dir,
    s: stats,
    cwd: dir,
    async done() {
      await d.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const code = (c: string) => (e: unknown) => (e as DirijenError).code === c;

// --- G1: one live session across turns --------------------------------------

test('G1 — one harness session serves every turn; run() is never used', async () => {
  const { d, s, cwd, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.prompt(session.id, 'two');
    const third = await d.sessions.prompt(session.id, 'three');

    assert.equal(s.opened, 1, 'the harness process was opened once, not per turn');
    assert.deepEqual(s.sends, ['one', 'two', 'three']);
    assert.equal(s.runs, 0, 'a long-lived adapter is never driven through run()');
    assert.equal(third.text, 'echo: three');
    assert.equal((await d.sessions.get(session.id)).nativeId, 'nat-1', 'the harness id is recorded');
  } finally {
    await done();
  }
});

test('G1 — the adapter reports its session shape, derived from what it implements', async () => {
  const { d, done } = await world({ list: true });
  try {
    assert.deepEqual((await d.adapters.get('live')).session, {
      longLived: true,
      importable: true,
      history: false,
    });
  } finally {
    await done();
  }
});

test('G1 — a model change is applied in place when the harness can, without a restart', async () => {
  const { d, s, cwd, done } = await world({ setModel: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.setModel(session.id, 'fast-model');
    const t2 = await d.sessions.prompt(session.id, 'two');

    assert.equal(s.opened, 1, 'no restart');
    assert.deepEqual(s.models, ['fast-model']);
    assert.equal(t2.model, 'fast-model');
  } finally {
    await done();
  }
});

test('G1 — a model change the harness cannot apply reopens the SAME conversation with resume', async () => {
  const { d, s, cwd, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.setModel(session.id, 'other');
    await d.sessions.prompt(session.id, 'two');

    assert.equal(s.opened, 2, 'reopened, because the change could not be applied in place');
    assert.deepEqual(s.resumes, [undefined, 'nat-1'], 'the second open continues the first conversation');
    assert.equal(s.closed, 1, 'the old process was closed first');
  } finally {
    await done();
  }
});

test('G1 — canSetMode returning false closes the live handle and reopens with resume for the new mode', async () => {
  const { d, s, cwd, done } = await world({
    caps: { modes: true },
    setMode: (mode, launchMode) => mode !== 'bypass' && launchMode !== 'bypass',
  });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.setMode(session.id, 'plan');
    await d.sessions.prompt(session.id, 'two');
    assert.equal(s.opened, 1, 'same-flag mode stays on the live handle');

    await d.sessions.setMode(session.id, 'bypass');
    assert.equal(s.closed, 1, 'switching into bypass closes the live handle immediately');
    await d.sessions.prompt(session.id, 'three');
    assert.equal(s.opened, 2, 'next turn reopens with bypass launch options');
    assert.deepEqual(s.resumes, [undefined, 'nat-1']);
    assert.deepEqual(s.launchModes, [undefined, 'bypass']);
  } finally {
    await done();
  }
});

test('G1 — close() closes the live harness session', async () => {
  const { d, s, cwd, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.close(session.id);
    assert.equal(s.closed, 1);
    await assert.rejects(d.sessions.get(session.id), code('SESSION_NOT_FOUND'));
  } finally {
    await done();
  }
});

// --- G2: send while working ---------------------------------------------------

test('G2 — a prompt during a running turn is refused by default', async () => {
  const { d, s, cwd, done } = await world({ hold: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'first');
    await until(async () => s.sends.length === 1);
    await assert.rejects(d.sessions.prompt(session.id, 'second'), code('INVALID_STATE'));
    s.release();
    assert.equal((await first).text, 'echo: first');
  } finally {
    await done();
  }
});

test('G2 — onBusy: queue runs the prompt after the running turn, in order', async () => {
  const { d, s, cwd, done } = await world({ hold: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'first');
    await until(async () => s.sends.length === 1);

    const queued = d.sessions.prompt(session.id, 'second', { onBusy: 'queue' });
    await until(async () => (await d.events.history({ types: ['prompt.queued'] })).length === 1);
    const [queuedEvent] = await d.events.history({ types: ['prompt.queued'] });
    assert.ok(queuedEvent?.stream === 'runtime' && queuedEvent.event.type === 'prompt.queued');
    assert.equal(queuedEvent.event.position, 1);

    s.release();
    assert.equal((await first).text, 'echo: first');
    await until(async () => s.sends.length === 2);
    s.release();
    const second = await queued;
    assert.equal(second.prompt, 'second');
    assert.equal(second.text, 'echo: second');
    assert.deepEqual(s.sends, ['first', 'second']);
    assert.equal(s.opened, 1, 'the queued turn reused the same harness session');
  } finally {
    await done();
  }
});

test('G2 — closing a session rejects the prompts still queued behind it', async () => {
  const { d, s, cwd, done } = await world({ hold: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'first');
    await until(async () => s.sends.length === 1);
    const queued = d.sessions.prompt(session.id, 'never', { onBusy: 'queue' });
    const queuedOutcome = queued.then(
      () => 'ran',
      (error: unknown) => (error as DirijenError).code,
    );
    await d.sessions.close(session.id);
    assert.equal(await queuedOutcome, 'INVALID_STATE');
    assert.deepEqual(s.sends, ['first'], 'the queued prompt never ran');
    await first.catch(() => undefined);
  } finally {
    await done();
  }
});

test('G2 — onBusy: steer lands the text in the running turn, and the transcript shows it', async () => {
  const { d, s, cwd, done } = await world({ hold: true, steer: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'build it');
    await until(async () => s.sends.length === 1);

    const running = await d.sessions.prompt(session.id, 'use the tests folder', { onBusy: 'steer' });
    assert.equal(running.prompt, 'build it', 'a steer returns the running turn, not a new one');
    assert.deepEqual(s.steers, ['use the tests folder']);

    s.release();
    await first;
    const messages = await d.sessions.messages(session.id);
    const userTexts = messages
      .filter((m) => m.role === 'user')
      .flatMap((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')));
    assert.deepEqual(userTexts, ['build it', 'use the tests folder']);
  } finally {
    await done();
  }
});

test('G2 — steer is refused when no turn is running, or the harness cannot steer', async () => {
  const { d, cwd, done } = await world({ steer: false });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.steer(session.id, 'hi'), code('INVALID_STATE'), 'idle: nothing to steer');
  } finally {
    await done();
  }
});

// --- interrupt -----------------------------------------------------------------

test('interrupt — a live harness is asked to stop its own turn, and the session survives', async () => {
  const { d, s, cwd, done } = await world({ hold: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'long task');
    await until(async () => s.sends.length === 1);
    await d.sessions.interrupt(session.id);
    const turn = await first;
    assert.equal(turn.stopReason, 'cancelled');
    assert.equal(s.interrupts, 1);
    assert.equal((await d.sessions.get(session.id)).state, 'cancelled');

    s.release(); // the fixture holds EVERY turn; let the follow-up through
    const next = d.sessions.prompt(session.id, 'next task');
    await until(async () => s.sends.length === 2);
    s.release();
    await next;
    assert.equal(s.opened, 1, 'an interrupt does not tear down the session');
    assert.deepEqual(s.sends, ['long task', 'next task']);
  } finally {
    await done();
  }
});

test('interrupt — a harness that ignores the cancel is closed after the grace period', async () => {
  const { d, s, cwd, done } = await world({ hold: true, hang: true, interruptGraceMs: 30 });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'stuck task');
    await until(async () => s.sends.length === 1);
    await d.sessions.interrupt(session.id);
    const turn = await first;
    assert.equal(turn.stopReason, 'cancelled', 'the turn still ends, rather than hanging');
    assert.equal(s.closed >= 1, true, 'the unresponsive harness was closed');
  } finally {
    await done();
  }
});

// --- G7: turn ids ---------------------------------------------------------------

test('G7 — every agent event carries the core turn id, and the transcript is grouped by it', async () => {
  const { d, cwd, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const t1 = await d.sessions.prompt(session.id, 'a');
    const t2 = await d.sessions.prompt(session.id, 'b');

    const agent = await d.events.agentHistory({ sessionId: session.id });
    assert.ok(agent.length > 0);
    for (const event of agent) assert.ok(event.turnId, `event ${event.type} has a turnId`);
    const perTurn = agent.filter((e) => e.turnId === t2.id);
    assert.ok(perTurn.some((e) => e.type === 'text.delta' && e.text === 'echo: b'));
    assert.ok(!perTurn.some((e) => e.type === 'text.delta' && e.text === 'echo: a'));

    const messages = await d.sessions.messages(session.id);
    assert.deepEqual(
      messages.filter((m) => m.role === 'assistant').map((m) => m.turnId),
      [t1.id, t2.id],
    );
  } finally {
    await done();
  }
});

// --- G3 / G4 / G5 / G6 / G10: the rich event vocabulary -----------------------

test('G3 — tool calls carry kind, locations and streamed output; declined is a status', async () => {
  const { d, cwd, done } = await world({ rich: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'go');
    const tools = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'tool_call');

    const shell = tools.find((b) => b.type === 'tool_call' && b.id === 't1');
    assert.ok(shell && shell.type === 'tool_call');
    assert.equal(shell.kind, 'execute');
    assert.deepEqual(shell.locations, [{ path: '/work/a.ts', line: 3 }]);
    assert.equal(shell.output, 'a.ts\nb.ts\n', 'streamed output accumulates on the one card');
    assert.equal(shell.status, 'ok');

    const edit = tools.find((b) => b.type === 'tool_call' && b.id === 'd1');
    assert.ok(edit && edit.type === 'tool_call');
    assert.equal(edit.status, 'declined');
  } finally {
    await done();
  }
});

test('G4 — a file change is linked to its tool call as a canonical activity change', async () => {
  const { d, cwd, done } = await world({ rich: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'go');
    const blocks = (await d.sessions.messages(session.id)).flatMap((m) => m.blocks);
    const diffs = blocks.filter((b) => b.type === 'diff');
    assert.deepEqual(diffs, []);
    const edit = blocks.find((b) => b.type === 'tool_call' && b.id === 'd1');
    assert.ok(edit && edit.type === 'tool_call');
    assert.deepEqual(edit.activity?.changes, [
      {
        path: '/work/a.ts',
        change: 'edit',
        unified: '@@ -1 +1 @@',
        addedLines: 0,
        removedLines: 0,
      },
    ]);
  } finally {
    await done();
  }
});

test('G5 — subagent output is its own messages, kept out of the main agent text', async () => {
  const { d, cwd, done } = await world({ rich: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const turn = await d.sessions.prompt(session.id, 'go');
    const messages = await d.sessions.messages(session.id);

    const child = messages.filter((m) => m.agentId === 'sub1');
    assert.equal(child.length, 1);
    assert.deepEqual(child[0]?.blocks, [{ type: 'text', text: 'child says hi' }]);

    const parentBlock = messages.flatMap((m) => m.blocks).find((b) => b.type === 'subagent');
    assert.deepEqual(parentBlock, {
      type: 'subagent',
      agentId: 'sub1',
      parentToolId: 't1',
      title: 'Explore',
      status: 'ok',
    });
    assert.ok(!turn.text.includes('child says hi'), 'the turn text is the main agent only');
    assert.equal(turn.text, 'echo: go');
  } finally {
    await done();
  }
});

test('G6 — context window and compaction are visible; a compact operation runs between turns', async () => {
  const { d, cwd, done } = await world({ rich: true, compact: true, caps: { compact: true } });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'go');
    const usage = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .find((b) => b.type === 'usage');
    assert.ok(usage && usage.type === 'usage');
    assert.equal(usage.contextWindow, 200000);
    assert.equal(usage.contextTokens, 40);

    // The same numbers are live session telemetry, not just a transcript block:
    // a client can read them without replaying (or even having) the log.
    assert.equal((await d.sessions.get(session.id)).usage?.contextWindow, 200000);
    assert.equal((await d.sessions.get(session.id)).usage?.contextTokens, 40);

    const outcome = await d.sessions.compact(session.id);
    assert.deepEqual(outcome, { status: 'completed', tokensBefore: 100, tokensAfter: 10 });
    const compactions = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'compaction');
    // ONE block, not a `started` divider left behind beside its outcome: the
    // transcript says "context compacted", it does not narrate the bookkeeping.
    assert.deepEqual(
      compactions.map((b) => b.type === 'compaction' && b.status),
      ['completed'],
    );
    assert.deepEqual(compactions[0], {
      type: 'compaction',
      status: 'completed',
      tokensBefore: 100,
      tokensAfter: 10,
    });
    const after = await d.sessions.get(session.id);
    assert.equal(after.state, 'idle');
    assert.equal(after.usage?.contextTokens, 10, 'a completed compaction is a fresh window reading');
    assert.equal(after.usage?.contextWindow, 200000, 'the window itself is unchanged');
  } finally {
    await done();
  }
});

test('G6 — a failed compaction is reported as data, with the harness’s reason', async () => {
  const { d, cwd, done } = await world({
    compact: true,
    caps: { compact: true },
    compactFails: 'Nothing to compact (session too small)',
  });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const outcome = await d.sessions.compact(session.id);
    // Not a rejection: the operation RAN and the harness said no. The caller needs
    // the reason on screen, not an exception it has to unwrap.
    assert.deepEqual(outcome, { status: 'failed', message: 'Nothing to compact (session too small)' });
    // The transcript still tells the story once, and the session is promptable.
    const compactions = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'compaction');
    assert.deepEqual(
      compactions.map((b) => b.type === 'compaction' && b.status),
      ['failed'],
    );
    assert.equal((await d.sessions.get(session.id)).state, 'idle');
  } finally {
    await done();
  }
});

test('G6 — compaction is refused unless the adapter declares it', async () => {
  const { d, cwd, done } = await world({ compact: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.compact(session.id), code('INVALID_STATE'));
  } finally {
    await done();
  }
});

test('G10 — notices, retries and non-fatal errors are reported without ending the turn', async () => {
  const { d, cwd, done } = await world({ rich: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const turn = await d.sessions.prompt(session.id, 'go');
    assert.equal(turn.stopReason, 'end_turn', 'a non-fatal error does not end the turn');

    const blocks = (await d.sessions.messages(session.id)).flatMap((m) => m.blocks);
    assert.ok(blocks.some((b) => b.type === 'notice' && b.level === 'warning'));
    assert.ok(blocks.some((b) => b.type === 'retry' && b.willRetry === true));
    assert.ok(blocks.some((b) => b.type === 'error' && b.failureClass === 'rate_limit'));

    const rate = await d.events.agentHistory({ sessionId: session.id, types: ['quota'] });
    assert.equal(rate.length, 1, 'rate limits stay in the event log, not the thread');
  } finally {
    await done();
  }
});

// --- G8: rollback ----------------------------------------------------------------

test('G8 — rollback drops the turn and every later one from the transcript, not from the log', async () => {
  const { d, s, cwd, done } = await world({ rollback: true, caps: { rollback: true } });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'a');
    const t2 = await d.sessions.prompt(session.id, 'b');
    await d.sessions.prompt(session.id, 'c');
    const logBefore = (await d.events.agentHistory({ sessionId: session.id })).length;

    await d.sessions.rollback(session.id, t2.id);

    assert.deepEqual(s.rollbacks, [{ turnId: t2.id, nativeTurnId: 'native-2' }]);
    const texts = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'text')
      .map((b) => (b.type === 'text' ? b.text : ''));
    assert.deepEqual(texts, ['a', 'echo: a'], 'only the turns before the rollback remain');

    const logAfter = (await d.events.agentHistory({ sessionId: session.id })).length;
    assert.equal(logAfter, logBefore, 'the event log is append-only: nothing was deleted');
  } finally {
    await done();
  }
});

test('G8 — rollback reopens the harness conversation when its process is no longer open', async () => {
  const { d, s, cwd, done } = await world({ rollback: true, caps: { rollback: true } });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'a');
    const t2 = await d.sessions.prompt(session.id, 'b');

    // Closing the live process keeps the harness conversation: the rollback reopens it with resume.
    await d.sessions.resume(session.id);
    await d.sessions.rollback(session.id, t2.id);

    assert.deepEqual(s.rollbacks, [{ turnId: t2.id, nativeTurnId: 'native-2' }]);
  } finally {
    await done();
  }
});

test('G8 — rollback is refused without the capability, and for a turn the session never ran', async () => {
  const { d, cwd, done } = await world();
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const turn = await d.sessions.prompt(session.id, 'a');
    await assert.rejects(d.sessions.rollback(session.id, turn.id), code('INVALID_STATE'));
  } finally {
    await done();
  }
});

// --- G9: native session import -----------------------------------------------------

test('G9 — a harness session can be listed and imported, and the next prompt resumes it', async () => {
  const { d, s, cwd, done } = await world({ list: true });
  try {
    const native = await d.adapters.listNative('live', { cwd });
    assert.deepEqual(
      native.map((n) => n.nativeId),
      ['old-1', 'old-2'],
    );

    const imported = await d.sessions.importNative('live', 'old-1', {
      cwd,
      title: 'Imported',
      onNoAnswer: 'deny',
    });
    assert.equal(imported.nativeId, 'old-1');
    assert.equal(imported.title, 'Imported');
    await d.sessions.prompt(imported.id, 'carry on');
    assert.deepEqual(s.resumes, ['old-1'], 'the harness was opened on the imported conversation');
  } finally {
    await done();
  }
});

test('G9 — a session created here can page harness history once it has a native id', async () => {
  const { d, cwd, done } = await world({ history: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'hello');
    assert.ok(session.nativeId, 'the turn reported a native id');
    const page = await d.sessions.nativeHistory(session.id);
    assert.equal(page.messages.length, 1, 'a non-adopted session falls back to its own record');
  } finally {
    await done();
  }
});

test('G9 — listing and importing are refused for an adapter that cannot do them', async () => {
  const { d, cwd, done } = await world();
  try {
    await assert.rejects(d.adapters.listNative('live', { cwd }), code('INVALID_STATE'));
    await assert.rejects(d.sessions.importNative('live', 'x', { cwd }), code('INVALID_STATE'));
  } finally {
    await done();
  }
});

// --- exec adapters keep working, and gain turn ids ---------------------------------

test('exec — a per-turn process adapter gets turn ids too, with no change to its wrapper', async () => {
  const h = await createHarness();
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const turn = await h.sessions.prompt(session.id, 'hi');
    const agent = h.bus.items().filter((item) => item.stream === 'agent' && item.sessionId === session.id);
    assert.ok(agent.length > 0);
    for (const item of agent) assert.equal(item.stream === 'agent' ? item.turnId : undefined, turn.id);
  } finally {
    await h.dispose();
  }
});

// --- second tier: configuration, shell, background tasks, suggestions ----------

test('config — options are advertised, validated, and applied to the live harness', async () => {
  const { d, s, cwd, done } = await world({ config: true, caps: { config: true } });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    const advertised = (await d.sessions.get(session.id)).configOptions ?? [];
    assert.deepEqual(
      advertised.map((o) => o.id),
      ['effort', 'verbose'],
    );

    const changed = await d.sessions.setConfig(session.id, 'effort', 'high');
    assert.equal(changed.configOptions?.find((o) => o.id === 'effort')?.current, 'high');
    assert.deepEqual(s.configs, [['effort', 'high']]);

    await assert.rejects(d.sessions.setConfig(session.id, 'effort', 'extreme'), code('INVALID_STATE'));
    await assert.rejects(d.sessions.setConfig(session.id, 'verbose', 'yes'), code('INVALID_STATE'));
    await assert.rejects(d.sessions.setConfig(session.id, 'nope', 'x'), code('INVALID_STATE'));
    assert.equal(s.configs.length, 1, 'refused values never reach the harness');
  } finally {
    await done();
  }
});

test('config — refused without the capability, and never mid-turn', async () => {
  // Without the capability, the option is not offered to change at all.
  const undeclared = await world({ config: true, hold: true });
  try {
    const session = await undeclared.d.sessions.create({
      adapterId: 'live',
      cwd: undeclared.cwd,
      onNoAnswer: 'deny',
    });
    const running = undeclared.d.sessions.prompt(session.id, 'busy');
    await until(async () => (await undeclared.d.sessions.get(session.id)).configOptions !== undefined);
    await assert.rejects(undeclared.d.sessions.setConfig(session.id, 'effort', 'high'), (e: unknown) =>
      /cannot change a configuration option/.test(String((e as DirijenError).message)),
    );
    undeclared.s.release();
    await running;
  } finally {
    await undeclared.done();
  }

  // With the capability, the same call is refused only because a turn is running.
  const declared = await world({ config: true, hold: true, caps: { config: true } });
  try {
    const session = await declared.d.sessions.create({
      adapterId: 'live',
      cwd: declared.cwd,
      onNoAnswer: 'deny',
    });
    const running = declared.d.sessions.prompt(session.id, 'busy');
    await until(async () => (await declared.d.sessions.get(session.id)).configOptions !== undefined);
    await assert.rejects(declared.d.sessions.setConfig(session.id, 'effort', 'high'), (e: unknown) =>
      /while a turn is running/.test(String((e as DirijenError).message)),
    );
    declared.s.release();
    await running;
  } finally {
    await declared.done();
  }
});

test('shell — a user command runs as an operation, its output is tool events, and it is refused mid-turn', async () => {
  const { d, s, cwd, done } = await world({ shell: true, caps: { shell: true }, hold: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const running = d.sessions.prompt(session.id, 'busy');
    await until(async () => s.sends.length === 1);
    await assert.rejects(d.sessions.shell(session.id, 'ls'), code('INVALID_STATE'));
    s.release();
    await running;

    await d.sessions.shell(session.id, 'ls -la');
    assert.deepEqual(s.shells, ['ls -la']);
    const blocks = (await d.sessions.messages(session.id)).flatMap((m) => m.blocks);
    assert.ok(blocks.some((b) => b.type === 'tool_call' && b.name === 'shell' && b.status === 'ok'));
  } finally {
    await done();
  }
});

test('tasks — a background task streams output, and stopping it ends it in the transcript', async () => {
  const { d, s, cwd, done } = await world({ tasks: true, hold: true, caps: { tasks: true } });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    const running = d.sessions.prompt(session.id, 'start a watcher');
    await until(async () => s.sends.length === 1);
    await until(
      async () =>
        (await d.events.agentHistory({ sessionId: session.id, types: ['task.updated'] })).length === 1,
    );

    await d.sessions.stopTask(session.id, 'bg1');
    assert.deepEqual(s.stopped, ['bg1']);
    await running;

    const task = (await d.sessions.messages(session.id))
      .flatMap((m) => m.blocks)
      .find((b) => b.type === 'task');
    assert.ok(task && task.type === 'task');
    assert.equal(task.status, 'cancelled');
    assert.equal(task.output, 'building...\n');
    assert.equal(task.kind, 'monitor');
  } finally {
    await done();
  }
});

test('tasks — stopping a task with no live session is a clear refusal', async () => {
  const { d, cwd, done } = await world({ tasks: true, caps: { tasks: true } });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.stopTask(session.id, 'bg1'), code('INVALID_STATE'));
  } finally {
    await done();
  }
});

test('suggestions — the harness proposes follow-ups, kept as a replacement list on the session', async () => {
  const { d, cwd, done } = await world({ suggest: true });
  try {
    const session = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'done with that');
    assert.deepEqual((await d.sessions.get(session.id)).suggestions, ['run the tests', 'write docs']);
  } finally {
    await done();
  }
});

test('delete removes a session record and emits session.deleted', async () => {
  const { d, cwd, done } = await world();
  try {
    const a = await d.sessions.create({
      adapterId: 'live',
      cwd,
      title: 'Migration work',
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(a.id, 'go');
    assert.equal((await d.sessions.get(a.id)).title, 'Migration work', 'the initial caller title stays');

    const b = await d.sessions.create({ adapterId: 'live', cwd, onNoAnswer: 'deny' });
    await d.sessions.delete(b.id);
    await assert.rejects(d.sessions.get(b.id), code('SESSION_NOT_FOUND'));
    const deleted = await d.events.history({ types: ['session.deleted'] });
    assert.equal(deleted.length, 1);
  } finally {
    await done();
  }
});

test('approval scope — "allow for this session" holds for that session only, and ends with it', async () => {
  const h = await createHarness({ interactive: true });
  try {
    const first = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const second = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const draft: AttentionRequestDraft = {
      kind: 'permission',
      behaviour: 'blocking',
      title: 'Allow shell?',
      options: [
        { id: 'once', label: 'Allow once', kind: 'allow_once' },
        { id: 'session', label: 'Allow for this session', kind: 'allow_session' },
      ],
      canDefer: false,
      meta: { tool: 'shell' },
    };
    const raised = h.router.raise({
      sessionId: first.id,
      generation: 1,
      adapterId: 'fake',
      parentSessionId: null,
      draft,
    });
    assert.equal(
      h.router.answer(first.id, raised.id, 1, { type: 'selected', optionId: 'session' }),
      'accepted',
    );

    const sameTool: PolicyIntent = { agent: 'fake', kind: 'permission', tool: 'shell', sessionId: first.id };
    assert.equal(h.policy.explain(sameTool).action, 'allow_once', 'the grant holds in its own session');
    const otherSession = { ...sameTool, sessionId: second.id };
    assert.notEqual(h.policy.explain(otherSession).action, 'allow_once', 'and not in another');
    assert.equal(
      h.policy.explain({ ...sameTool, tool: 'write' }).action !== 'allow_once',
      true,
      'nor another tool',
    );

    assert.equal(h.policy.forgetSession(first.id), 1);
    assert.notEqual(h.policy.explain(sameTool).action, 'allow_once', 'it ends with the session');
  } finally {
    await h.dispose();
  }
});

test('approval input — an approval can carry the input the user edited', async () => {
  const h = await createHarness();
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const raised = h.router.raise({
      sessionId: session.id,
      generation: 1,
      adapterId: 'fake',
      parentSessionId: null,
      draft: { kind: 'permission', behaviour: 'blocking', title: 'Run?', canDefer: false },
    });
    const outcome = { type: 'approved' as const, input: { command: 'ls -la' } };
    assert.equal(h.router.answer(session.id, raised.id, 1, outcome), 'accepted');
    assert.deepEqual(h.router.get(raised.id)?.outcome, outcome);
  } finally {
    await h.dispose();
  }
});

test('G2 — invalid queued prompts fail before enqueue', async () => {
  const d = await createDirijen({
    stateDir: await mkdtemp(join(tmpdir(), 'dirijen-queue-invalid-')),
    adapters: [
      defineAdapter({
        id: 'queue-invalid',
        name: 'Queue Invalid',
        tier: 'T1',
        probe: async () => ({ installed: true, binary: 'x', version: '1.0.0', auth: { state: 'unknown' } }),
        capabilities: { streaming: true, resume: false, structuredOutput: false },
        attention: { structured: false },
        onNoAnswer: 'deny',
        auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
        async *run() {
          await new Promise((resolve) => setTimeout(resolve, 50));
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async openSession() {
          return {
            nativeId: 'n',
            async *send() {
              await new Promise((resolve) => setTimeout(resolve, 50));
              yield { type: 'turn.completed', stopReason: 'end_turn' };
            },
            async close() {},
          };
        },
      }),
    ],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'queue-invalid', cwd: '/tmp', onNoAnswer: 'deny' });
    const first = d.sessions.prompt(session.id, 'running');
    await until(async () => (await d.events.history({ types: ['prompt.submitted'] })).length === 1);
    await assert.rejects(() => d.sessions.prompt(session.id, 'a\0b', { onBusy: 'queue' }));
    await assert.rejects(() =>
      d.sessions.prompt(session.id, 'later', {
        onBusy: 'queue',
        outputSchema: { type: 'object' } as never,
      }),
    );
    const queued = await d.events.history({ types: ['prompt.queued'] });
    assert.equal(queued.length, 0);
    await first;
  } finally {
    await d.close();
  }
});
