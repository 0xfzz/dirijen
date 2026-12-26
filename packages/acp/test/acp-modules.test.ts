/**
 * Unit tests for the `transport/acp/*` modules, with no child process.
 *
 * The RPC client takes a `write` function, so a scripted "agent" is just a closure
 * that answers frames. That is what the split bought: the handshake and the inbound
 * handler are testable as plain functions.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEventQueue } from '@dirijen/harness-kit';
import type { AgentEvent, AttentionOutcome } from '@dirijen/protocol/adapter';
import {
  establishSession,
  extraModesFromLaunchSpec,
  resolveAcpArgv,
  sessionStartedEvent,
} from '../src/transport/handshake.ts';
import { createInboundHandler, type InboundOptions } from '../src/transport/inbound.ts';
import {
  configOptionsFromAcp,
  createConfigAdoption,
  type RpcMessage,
  replyErrorMessage,
  thoughtConfigOption,
  thoughtOptionOffers,
} from '../src/transport/protocol.ts';
import { createRpcClient } from '../src/transport/rpc.ts';
import {
  type AcpProcess,
  initialSessionEvents,
  streamPromptTurn,
  type TurnTiming,
  turnEndEvents,
} from '../src/transport/turn.ts';
import { eventsFromUpdate } from '../src/transport/updates.ts';
import { markersOf, processOptionsFromHarness } from '../src/transport.ts';

type Reply = (params: Record<string, unknown>) => Record<string, unknown> | { error: unknown };

/** An in-memory agent: answers each request from `replies`, and records what it saw. */
function scriptedAgent(replies: Record<string, Reply>) {
  const seen: Array<{ method: string; params: Record<string, unknown> }> = [];
  const written: unknown[] = [];
  let rpc: ReturnType<typeof createRpcClient>;
  rpc = createRpcClient((frame) => {
    const message = JSON.parse(frame) as RpcMessage;
    written.push(message);
    if (message.id === undefined || !message.method) return;
    const params = (message.params ?? {}) as Record<string, unknown>;
    seen.push({ method: message.method, params });
    const reply = replies[message.method]?.(params) ?? {};
    // Answer asynchronously, as a real process would.
    queueMicrotask(() =>
      rpc.settle({
        jsonrpc: '2.0',
        id: message.id,
        ...('error' in reply ? reply : { result: reply }),
      } as RpcMessage),
    );
  });
  return { rpc, seen, written };
}

test('rpc — a response settles only the request that caused it', async () => {
  const sent: string[] = [];
  const rpc = createRpcClient((frame) => sent.push(frame));
  const a = rpc.request('a', {});
  const b = rpc.request('b', {});
  assert.equal(rpc.settle({ jsonrpc: '2.0', id: '2', result: { n: 2 } }), true);
  assert.deepEqual((await b).result, { n: 2 });
  assert.equal(rpc.settle({ jsonrpc: '2.0', id: '2', result: {} }), false, 'a duplicate settles nothing');
  assert.equal(
    rpc.settle({ jsonrpc: '2.0', id: '9', method: 'x' }),
    false,
    'a request FROM the peer is not a response',
  );
  rpc.settle({ jsonrpc: '2.0', id: '1', result: { n: 1 } });
  assert.deepEqual((await a).result, { n: 1 });
  assert.equal(sent.length, 2);
});

test('rpc — rejectAll rejects all in-flight requests on EOF', async () => {
  const rpc = createRpcClient(() => {});
  const settled = rpc.request('done', {});
  rpc.settle({ jsonrpc: '2.0', id: '1', result: { ok: true } });
  assert.deepEqual((await settled).result, { ok: true });

  const inflightA = rpc.request('initialize', {});
  const inflightB = rpc.request('session/prompt', {});
  rpc.rejectAll('stdout closed');

  await assert.rejects(inflightA, { code: 'INVALID_STATE', message: /initialize: stdout closed/ });
  await assert.rejects(inflightB, { code: 'INVALID_STATE', message: /session\/prompt: stdout closed/ });
  await assert.rejects(
    rpc.request('after', {}),
    { code: 'INVALID_STATE', message: /after: stdout closed/ },
    'a request after close/EOF rejects instead of entering a pending map nobody will drain',
  );
  assert.equal(rpc.pendingCount?.(), 0);
});

test('handshake — a new session sends initialize then session/new', async () => {
  const { rpc, seen } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({
      sessionId: 's1',
      modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] },
    }),
  });
  const session = await establishSession(rpc, { cwd: '/w' });
  assert.deepEqual(
    seen.map((s) => s.method),
    ['initialize', 'session/new'],
  );
  assert.equal(session.sessionId, 's1');
  assert.equal(session.currentMode, 'default');
  assert.deepEqual(
    session.offeredModes.map((m) => m.id),
    ['default'],
  );
});

/** An opencode-shaped `configOptions` list: model + effort + mode. */
function opencodeConfigOptions(effortCurrent = 'default') {
  return [
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'prov/a',
      options: [{ value: 'prov/a', name: 'Prov / A' }],
    },
    {
      id: 'effort',
      name: 'Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: effortCurrent,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High', description: 'Think harder' },
        { value: 'default', name: 'Default' },
      ],
    },
    {
      id: 'mode',
      name: 'Session Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'build',
      options: [{ value: 'build', name: 'build' }],
    },
  ];
}

test('configOptionsFromAcp — thought_level normalizes to thought; model/mode excluded on request', () => {
  const all = configOptionsFromAcp({ configOptions: opencodeConfigOptions() });
  assert.deepEqual(
    all.map((o) => o.id),
    ['model', 'effort', 'mode'],
  );
  const thought = thoughtConfigOption(all);
  assert.equal(thought?.category, 'thought');
  assert.deepEqual(thought?.choices, [
    { value: 'low', name: 'Low' },
    { value: 'high', name: 'High', detail: 'Think harder' },
    { value: 'default', name: 'Default' },
  ]);

  const filtered = configOptionsFromAcp(
    { configOptions: opencodeConfigOptions() },
    { excludeModel: true, excludeMode: true },
  );
  assert.deepEqual(
    filtered.map((o) => o.id),
    ['effort'],
  );

  // An agy-shaped thought option (id `thought_level`) normalizes the same way.
  const agy = configOptionsFromAcp({
    configOptions: [
      {
        id: 'thought_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [{ value: 'low', name: 'Low' }],
      },
      { id: 'fast', name: 'Fast', category: 'mystery', type: 'boolean', currentValue: true },
    ],
  });
  assert.equal(agy[0]?.category, 'thought');
  assert.equal(agy[0]?.current, 'high');
  assert.equal(agy[1]?.category, 'other', 'an unrecognized category degrades to other, not a lie');
  assert.equal(agy[1]?.current, true);
});

test('handshake — effort is applied to the thought option after the model, and reply options adopted', async () => {
  const afterModel = opencodeConfigOptions('low');
  const { rpc, seen } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({ sessionId: 's1', configOptions: opencodeConfigOptions() }),
    'session/set_config_option': (params) =>
      params['configId'] === 'model'
        ? { configOptions: afterModel }
        : { configOptions: opencodeConfigOptions(String(params['value'])) },
  });
  const session = await establishSession(rpc, {
    cwd: '/w',
    model: 'prov/a',
    effort: 'high',
    models: {
      set: {
        method: 'session/set_config_option',
        params: ({ session, model }) => ({ sessionId: session, configId: 'model', value: model }),
      },
    },
    mapConfigOptions: (source) => configOptionsFromAcp(source, { excludeModel: true, excludeMode: true }),
  });

  const sets = seen.filter((s) => s.method === 'session/set_config_option');
  assert.deepEqual(
    sets.map((s) => [s.params['configId'], s.params['value']]),
    [
      ['model', 'prov/a'],
      ['effort', 'high'],
    ],
    'model first (levels are per-model), then effort on the adopted thought option',
  );
  assert.deepEqual(
    session.configOptions?.map((o) => o.id),
    ['effort'],
  );
  assert.equal(session.thoughtOptionId, 'effort');
  assert.equal(thoughtConfigOption(session.configOptions ?? [])?.current, 'high');
  assert.equal(session.effortUnsupported, false);

  const events = initialSessionEvents(session, '/w');
  assert.ok(
    events.some((e) => e.type === 'config'),
    'the initial events carry the config list',
  );
});

test('handshake — a requested level with no thought option is left, flagged, never failed', async () => {
  const { rpc, seen } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({
      sessionId: 's1',
      configOptions: opencodeConfigOptions().filter((o) => o.category !== 'thought_level'),
    }),
  });
  const session = await establishSession(rpc, { cwd: '/w', effort: 'high' });
  assert.equal(session.effortUnsupported, true);
  assert.equal(
    seen.some((s) => s.method === 'session/set_config_option'),
    false,
    'nothing was sent to a model with no adjustable level',
  );
  const events = initialSessionEvents(session, '/w');
  assert.ok(
    events.some((e) => e.type === 'notice' && e.code === 'EFFORT_UNSUPPORTED'),
    'the user is told the level was not applied',
  );
});

test('handshake — a rejected effort level fails setup loudly', async () => {
  const { rpc } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({ sessionId: 's1', configOptions: opencodeConfigOptions() }),
    'session/set_config_option': () => ({ error: { code: -32602, message: 'unknown level' } }),
  });
  // `high` IS advertised by the thought option, yet the harness rejects it:
  // that is a genuine setup failure and must stay loud.
  await assert.rejects(
    establishSession(rpc, { cwd: '/w', effort: 'high' }),
    /rejected thinking\/effort level/,
  );
});

test('handshake — a level the current model does not offer is simply not sent', async () => {
  const { rpc, seen } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({ sessionId: 's1', configOptions: opencodeConfigOptions() }),
    'session/set_config_option': () => ({ error: { code: -32602, message: 'unknown level' } }),
  });
  // `extreme` is a stale selection learned under another model: the thought
  // option advertises only low/high/default, so nothing is sent and setup
  // succeeds, flagged unsupported — never a failed turn.
  const session = await establishSession(rpc, { cwd: '/w', effort: 'extreme' });
  assert.equal(session.effortUnsupported, true);
  assert.equal(
    seen.some((s) => s.method === 'session/set_config_option'),
    false,
    'the un-offered level was never sent to the harness',
  );
});

test('handshake — a model switch whose reply carries no configOptions drops the stale thought option', async () => {
  const { rpc, seen } = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({ sessionId: 's1', configOptions: opencodeConfigOptions() }),
    // The agy shape: `session/set_model` answers `{}` — no refreshed options.
    'session/set_config_option': (params) =>
      params['configId'] === 'model' ? {} : { configOptions: opencodeConfigOptions(String(params['value'])) },
  });
  const session = await establishSession(rpc, {
    cwd: '/w',
    model: 'prov/b',
    effort: 'high',
    models: {
      set: {
        method: 'session/set_config_option',
        params: ({ session, model }) => ({ sessionId: session, configId: 'model', value: model }),
      },
    },
    mapConfigOptions: (source) => configOptionsFromAcp(source, { excludeModel: true, excludeMode: true }),
  });
  assert.equal(session.thoughtOptionId, undefined, 'the previous model’s thought option is not carried over');
  assert.equal(session.effortUnsupported, true, 'effort is left, not addressed to the stale option');
  assert.deepEqual(
    session.configOptions?.filter((o) => o.category === 'thought'),
    [],
    'no stale thought option is advertised to the session fold either',
  );
  assert.deepEqual(
    seen.filter((s) => s.method === 'session/set_config_option').map((s) => s.params['configId']),
    ['model'],
    'only the model switch was sent',
  );
});

test('updates — config_options_update maps through the spec mapper, else stays raw', () => {
  const update = { sessionUpdate: 'config_options_update', configOptions: opencodeConfigOptions() };
  const mapped = eventsFromUpdate(update, undefined, (source) =>
    configOptionsFromAcp(source, { excludeModel: true, excludeMode: true }),
  );
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0]?.type, 'config');
  assert.deepEqual(mapped[0]?.type === 'config' ? mapped[0].options.map((o) => o.id) : [], ['effort']);

  const raw = eventsFromUpdate(update);
  assert.equal(raw[0]?.type, 'raw', 'no mapper declared, no filtered list invented');
});

test('handshake — resume prefers session/resume, falls back to load, else refuses', async () => {
  const resumable = scriptedAgent({
    initialize: () => ({ agentCapabilities: { sessionCapabilities: { resume: {} }, loadSession: true } }),
    'session/resume': () => ({ sessionId: 's1' }),
  });
  await establishSession(resumable.rpc, { cwd: '/w', resume: 's1' });
  assert.equal(resumable.seen[1]?.method, 'session/resume');

  const loadable = scriptedAgent({
    initialize: () => ({ agentCapabilities: { loadSession: true } }),
    'session/load': () => ({ sessionId: 's1' }),
  });
  await establishSession(loadable.rpc, { cwd: '/w', resume: 's1' });
  assert.equal(loadable.seen[1]?.method, 'session/load');

  const bare = scriptedAgent({ initialize: () => ({ agentCapabilities: {} }) });
  await assert.rejects(
    establishSession(bare.rpc, { cwd: '/w', resume: 's1' }),
    /neither session\/resume nor loadSession/,
  );
});

test('handshake — an undeclared transport and a fork without an extension are refused', async () => {
  const stdioOnly = scriptedAgent({ initialize: () => ({ agentCapabilities: {} }) });
  await assert.rejects(
    establishSession(stdioOnly.rpc, {
      cwd: '/w',
      mcpServers: [{ name: 'r', transport: 'http', url: 'http://x' }],
    }),
    /MCP over 'http'/,
  );
  const noFork = scriptedAgent({ initialize: () => ({ agentCapabilities: {} }) });
  await assert.rejects(establishSession(noFork.rpc, { cwd: '/w', fork: 'p' }), /no session\/fork/);
});

test('handshake — a canonical mode is translated, then validated against what the agent offers', async () => {
  const modes = { set: { method: 'session/set_mode', params: (v: { session: string; mode: string }) => v } };
  const replies = {
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({ sessionId: 's1', modes: { availableModes: [{ id: 'auto' }] } }),
    'session/set_mode': () => ({}),
  };
  const ok = scriptedAgent(replies);
  await establishSession(ok.rpc, { cwd: '/w', permissionMode: 'bypass', modes, modeMap: { bypass: 'auto' } });
  assert.deepEqual(ok.seen.at(-1)?.params, { session: 's1', mode: 'auto' }, "sent in the agent's vocabulary");

  const bad = scriptedAgent(replies);
  await assert.rejects(
    establishSession(bad.rpc, { cwd: '/w', permissionMode: 'ask', modes, modeMap: { ask: 'nope' } }),
    /no mode 'nope'/,
  );

  const launchSpec = {
    bypass: {
      args: ['--dangerously-skip-permissions'],
      name: 'Bypass',
      detail: 'Approve everything without asking.',
    },
  };
  assert.deepEqual(resolveAcpArgv(['agy', 'acp'], launchSpec, 'bypass'), [
    'agy',
    'acp',
    '--dangerously-skip-permissions',
  ]);
  assert.deepEqual(
    resolveAcpArgv(['agy', 'acp', '--dangerously-skip-permissions'], launchSpec, 'bypass'),
    ['agy', 'acp', '--dangerously-skip-permissions'],
    'does not duplicate launch flags already in base argv',
  );
  assert.deepEqual(resolveAcpArgv(['agy', 'acp'], launchSpec, 'ask'), ['agy', 'acp']);

  const withExtra = scriptedAgent({
    initialize: () => ({ agentCapabilities: {} }),
    'session/new': () => ({
      sessionId: 's1',
      modes: { availableModes: [{ id: 'default' }, { id: 'auto' }] },
    }),
    'session/set_mode': () => ({}),
  });
  const est = await establishSession(withExtra.rpc, {
    cwd: '/w',
    permissionMode: 'bypass',
    modes,
    modeMap: { bypass: 'auto' },
    extraModes: extraModesFromLaunchSpec(launchSpec),
  });
  const started = sessionStartedEvent(est, '/w');
  assert.equal(started.type, 'session.started');
  assert.deepEqual(
    started.modes?.available.map((m) => m.id),
    ['default', 'auto', 'bypass'],
  );
});

// --- turn hold -------------------------------------------------------------

/** An in-memory `AcpProcess` whose prompt answers at once and never exits (unless `setExit` says so). */
function fakeTurnProc() {
  const queue = createEventQueue<AgentEvent>();
  const subagents = new Set<string>();
  const tasks = new Set<string>();
  let exit: number | undefined;
  const { rpc } = scriptedAgent({ 'session/prompt': () => ({ stopReason: 'end_turn' }) });
  const proc = {
    rpc,
    queue,
    exitCode: () => exit,
    openSubagents: () => [...subagents],
    forgetSubagents: (ids: readonly string[]) => {
      for (const id of ids) subagents.delete(id);
    },
    openTasks: () => [...tasks],
    forgetTasks: (ids: readonly string[]) => {
      for (const id of ids) tasks.delete(id);
    },
  } as unknown as AcpProcess;
  const push = (event: AgentEvent): void => {
    if (event.type === 'subagent.started') subagents.add(event.agentId);
    if (event.type === 'task.started') tasks.add(event.taskId);
    queue.push(event);
  };
  const setExit = (code: number): void => {
    exit = code;
    queue.wake();
  };
  return { proc, push, setExit };
}

const SHORT_HOLDS = { subagentMs: 40, backgroundTaskMs: 40, tailQuietMs: 10, backgroundTailQuietMs: 10 };

/** Deterministic clock + timer seam for hold-deadline tests. */
function fakeTurnTiming(start = 0) {
  let now = start;
  let nextId = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const scheduledDelays: number[] = [];
  let cancelled = 0;
  let maxLive = 0;
  const timing: TurnTiming = {
    now: () => now,
    schedule(callback, ms) {
      const delay = Math.max(0, ms);
      const id = nextId++;
      scheduledDelays.push(delay);
      timers.set(id, { at: now + delay, callback });
      maxLive = Math.max(maxLive, timers.size);
      return () => {
        if (timers.delete(id)) cancelled += 1;
      };
    },
  };

  const flushMicrotasks = async (): Promise<void> => {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  };

  const advance = async (ms: number): Promise<void> => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      const [id, timer] = due;
      timers.delete(id);
      now = timer.at;
      timer.callback();
      await flushMicrotasks();
    }
    now = target;
    await flushMicrotasks();
  };

  const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (predicate()) return;
      await flushMicrotasks();
    }
    assert.fail(`timed out waiting for ${label}`);
  };

  return {
    timing,
    advance,
    waitFor,
    flushMicrotasks,
    pendingTimers: () => timers.size,
    pendingAt: () => [...timers.values()].map((timer) => timer.at),
    scheduledDelays,
    get cancelled() {
      return cancelled;
    },
    get maxLive() {
      return maxLive;
    },
  };
}

test('turn hold — injected clock keeps one deadline across held waits and fires at it', async () => {
  const { proc, push } = fakeTurnProc();
  push({ type: 'subagent.started', agentId: 'child-1' });
  const fake = fakeTurnTiming(1_000);
  const controller = new AbortController();
  const events: AgentEvent[] = [];
  const consuming = (async (): Promise<void> => {
    for await (const event of streamPromptTurn({
      proc,
      sessionId: 's1',
      content: [],
      label: 'fake',
      signal: controller.signal,
      holds: { subagentMs: 100, backgroundTaskMs: 100, tailQuietMs: 10, backgroundTailQuietMs: 10 },
      timing: fake.timing,
    })) {
      events.push(event);
    }
  })();
  try {
    await fake.waitFor(
      () => fake.pendingTimers() === 1 && events.some((event) => event.type === 'subagent.started'),
      'first hold wait',
    );
    assert.deepEqual(fake.pendingAt(), [1_100], 'first wait is due at settledAt + ceiling');
    assert.deepEqual(fake.scheduledDelays, [100]);

    // Advance 40ms, then deliver a child frame: the wait resolves early and its
    // timer must be cleared instead of lingering for the full 100ms.
    await fake.advance(40);
    push({ type: 'text.delta', text: 'child progress' });
    await fake.waitFor(
      () =>
        events.some((event) => event.type === 'text.delta') &&
        fake.pendingTimers() === 1 &&
        fake.scheduledDelays.length === 2,
      're-entered hold wait',
    );
    assert.deepEqual(fake.pendingAt(), [1_100], 're-entry keeps the original deadline');
    assert.deepEqual(fake.scheduledDelays, [100, 60], 'second wait only covers the remaining 60ms');
    assert.ok(fake.cancelled >= 1, 'the resolved wait cleared its timer');
    assert.equal(fake.maxLive, 1, 'at most one timer is ever live');

    await fake.advance(59);
    assert.equal(
      events.some((event) => event.type === 'turn.completed'),
      false,
    );
    await fake.advance(1);
    await consuming;

    assert.ok(
      events.some(
        (event) =>
          event.type === 'subagent.finished' && event.agentId === 'child-1' && event.status === 'cancelled',
      ),
    );
    assert.ok(events.some((event) => event.type === 'notice'));
    assert.equal(events.findLast((event) => event.type === 'turn.completed')?.type, 'turn.completed');
    assert.equal(fake.pendingTimers(), 0, 'no timer left behind after the deadline');
  } finally {
    controller.abort();
    consuming.catch(() => undefined);
  }
});

test('turn hold — aborting a held wait clears its timer immediately', async () => {
  const { proc, push } = fakeTurnProc();
  push({ type: 'task.started', taskId: 'sh-1' });
  const fake = fakeTurnTiming(500);
  const controller = new AbortController();
  const events: AgentEvent[] = [];
  const consuming = (async (): Promise<void> => {
    for await (const event of streamPromptTurn({
      proc,
      sessionId: 's1',
      content: [],
      label: 'fake',
      signal: controller.signal,
      holds: { subagentMs: 400, backgroundTaskMs: 400, tailQuietMs: 10, backgroundTailQuietMs: 10 },
      timing: fake.timing,
    })) {
      events.push(event);
    }
  })();
  consuming.catch(() => undefined);

  try {
    await fake.waitFor(
      () => fake.pendingTimers() === 1 && events.some((event) => event.type === 'task.started'),
      'hold wait',
    );
    assert.deepEqual(fake.pendingAt(), [900]);
    controller.abort(new Error('interrupt'));
    await assert.rejects(consuming, /interrupt/);
    assert.equal(fake.pendingTimers(), 0, 'the abort cleared the pending hold timer');
    assert.ok(fake.cancelled >= 1);
    assert.ok(
      events.some(
        (event) => event.type === 'task.finished' && event.taskId === 'sh-1' && event.status === 'cancelled',
      ),
    );
  } finally {
    controller.abort();
  }
});

test('turn hold — ceiling expiry closes subagents and tasks as cancelled, never stranded running', async () => {
  const { proc, push } = fakeTurnProc();
  push({ type: 'subagent.started', agentId: 'child-9' });
  push({ type: 'task.started', taskId: 'sh-9' });

  const events: AgentEvent[] = [];
  for await (const event of streamPromptTurn({
    proc,
    sessionId: 's1',
    content: [],
    label: 'fake',
    holds: SHORT_HOLDS,
  })) {
    events.push(event);
  }

  assert.ok(
    events.some((e) => e.type === 'subagent.finished' && e.agentId === 'child-9' && e.status === 'cancelled'),
    `no synthetic subagent finish in: ${JSON.stringify(events.map((e) => e.type))}`,
  );
  assert.ok(
    events.some((e) => e.type === 'task.finished' && e.taskId === 'sh-9' && e.status === 'cancelled'),
  );
  assert.ok(events.some((e) => e.type === 'notice'));
  const done = events.findLast((e) => e.type === 'turn.completed');
  assert.equal(done?.type === 'turn.completed' ? done.stopReason : undefined, 'end_turn');
  assert.deepEqual(proc.openSubagents(), [], 'forgotten children cannot hold the next turn');
  assert.deepEqual(proc.openTasks(), []);
});

test('turn hold — an abort during the hold frees the turn and forgets child and task alike', async () => {
  const { proc, push } = fakeTurnProc();
  push({ type: 'subagent.started', agentId: 'child-9' });
  push({ type: 'task.started', taskId: 'sh-9' });

  const controller = new AbortController();
  const events: AgentEvent[] = [];
  const consuming = (async (): Promise<void> => {
    for await (const event of streamPromptTurn({
      proc,
      sessionId: 's1',
      content: [],
      label: 'fake',
      signal: controller.signal,
      holds: { subagentMs: 60_000, backgroundTaskMs: 60_000, tailQuietMs: 10, backgroundTailQuietMs: 10 },
    })) {
      events.push(event);
    }
  })();
  consuming.catch(() => undefined);

  // Wait until the hold is entered (both starts delivered), then interrupt:
  // the prompt already settled, so only the signal can free the turn.
  while (!events.some((e) => e.type === 'task.started')) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  controller.abort(new Error('interrupt'));
  await assert.rejects(consuming, /interrupt/);

  assert.ok(
    events.some((e) => e.type === 'subagent.finished' && e.agentId === 'child-9' && e.status === 'cancelled'),
    `no synthetic subagent finish on abort in: ${JSON.stringify(events.map((e) => e.type))}`,
  );
  assert.ok(
    events.some((e) => e.type === 'task.finished' && e.taskId === 'sh-9' && e.status === 'cancelled'),
  );
  assert.deepEqual(proc.openSubagents(), [], 'the forgotten child must not hold the next turn open');
  assert.deepEqual(proc.openTasks(), []);

  // The NEXT turn on the same process completes promptly (tail only).
  const next: AgentEvent[] = [];
  for await (const event of streamPromptTurn({
    proc,
    sessionId: 's1',
    content: [],
    label: 'fake',
    holds: SHORT_HOLDS,
  })) {
    next.push(event);
  }
  assert.equal(next.findLast((e) => e.type === 'turn.completed')?.type, 'turn.completed');
});

test('turn hold — the process exiting with work open closes it as cancelled, never stranded', async () => {
  const { proc, push, setExit } = fakeTurnProc();
  push({ type: 'subagent.started', agentId: 'child-9' });
  push({ type: 'task.started', taskId: 'sh-9' });

  const events: AgentEvent[] = [];
  const consuming = (async (): Promise<void> => {
    for await (const event of streamPromptTurn({
      proc,
      sessionId: 's1',
      content: [],
      label: 'fake',
      holds: { subagentMs: 60_000, backgroundTaskMs: 60_000, tailQuietMs: 10, backgroundTailQuietMs: 10 },
    })) {
      events.push(event);
    }
  })();

  // Let the turn settle into its hold, then kill the process under it: the
  // hold is gated on the process being alive, so this exit path must close
  // the open lifetimes itself instead of stranding them at `running`.
  while (!events.some((e) => e.type === 'task.started')) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  setExit(1);
  await consuming;

  assert.ok(
    events.some((e) => e.type === 'subagent.finished' && e.agentId === 'child-9' && e.status === 'cancelled'),
    `no synthetic subagent finish on process exit in: ${JSON.stringify(events.map((e) => e.type))}`,
  );
  assert.ok(
    events.some((e) => e.type === 'task.finished' && e.taskId === 'sh-9' && e.status === 'cancelled'),
    'no synthetic task finish on process exit',
  );
  assert.deepEqual(proc.openSubagents(), [], 'the dead child must not hold the next turn open');
  assert.deepEqual(proc.openTasks(), []);
});

test('turn hold — dead tracked background task closes immediately on prompt settle', {
  timeout: 5_000,
}, async () => {
  const { proc, push } = fakeTurnProc();
  push({ type: 'task.started', taskId: 'sh-done' });
  let dead = ['sh-done'];
  (proc as AcpProcess).deadTasks = () => {
    const out = dead.filter((id) => proc.openTasks().includes(id));
    dead = [];
    return out;
  };
  (proc as AcpProcess).taskPollMs = () => 15;

  const start = Date.now();
  const events: AgentEvent[] = [];
  for await (const event of streamPromptTurn({
    proc,
    sessionId: 's1',
    content: [],
    label: 'fake',
    holds: { subagentMs: 60_000, backgroundTaskMs: 60_000, tailQuietMs: 10, backgroundTailQuietMs: 20 },
  })) {
    events.push(event);
  }
  const elapsed = Date.now() - start;

  assert.ok(elapsed < 1_000, `expected prompt settle without waiting for ceiling, took ${elapsed}ms`);
  assert.ok(
    events.some((e) => e.type === 'task.finished' && e.taskId === 'sh-done' && e.status === 'ok'),
    `expected ok finish for exited task in: ${JSON.stringify(events)}`,
  );
  assert.ok(
    !events.some((e) => e.type === 'notice'),
    'exited task must not emit a cancelled/ceiling warning notice',
  );
  assert.deepEqual(proc.openTasks(), []);
});

test('turn hold — polls tracked background task until it exits, then catches late wake', {
  timeout: 5_000,
}, async () => {
  const { proc, push } = fakeTurnProc();
  push({ type: 'task.started', taskId: 'sh-live' });
  let alive = true;
  setTimeout(() => {
    alive = false;
  }, 45);
  (proc as AcpProcess).deadTasks = () => (!alive && proc.openTasks().includes('sh-live') ? ['sh-live'] : []);
  (proc as AcpProcess).taskPollMs = () => 15;

  // Simulate opencode waking shortly after the shell process exits.
  setTimeout(() => {
    push({ type: 'text.delta', text: 'all done after shell exit' });
  }, 65);

  const start = Date.now();
  const events: AgentEvent[] = [];
  for await (const event of streamPromptTurn({
    proc,
    sessionId: 's1',
    content: [],
    label: 'fake',
    holds: { subagentMs: 60_000, backgroundTaskMs: 60_000, tailQuietMs: 10, backgroundTailQuietMs: 80 },
  })) {
    events.push(event);
  }
  const elapsed = Date.now() - start;

  assert.ok(elapsed < 1_000, `expected prompt to end shortly after wake, took ${elapsed}ms`);
  const finishedAt = events.findIndex(
    (e) => e.type === 'task.finished' && e.taskId === 'sh-live' && e.status === 'ok',
  );
  const wakeAt = events.findIndex(
    (e) => e.type === 'text.delta' && e.text.includes('all done after shell exit'),
  );
  const completedAt = events.findLastIndex((e) => e.type === 'turn.completed');
  assert.ok(finishedAt >= 0, `expected task.finished in: ${JSON.stringify(events)}`);
  assert.ok(wakeAt > finishedAt, `expected wake text after task.finished: ${JSON.stringify(events)}`);
  assert.ok(completedAt > wakeAt, `expected turn.completed after wake text: ${JSON.stringify(events)}`);
  assert.deepEqual(proc.openTasks(), []);
});

// --- inbound ---------------------------------------------------------------

const permission = (id: number): RpcMessage => ({
  jsonrpc: '2.0',
  id,
  method: 'session/request_permission',
  params: {
    toolCall: { title: 'Run rm' },
    options: [
      { optionId: 'yes', kind: 'allow_once', name: 'Yes' },
      { optionId: 'no', kind: 'reject_once', name: 'No' },
    ],
  },
});

function inbound(
  onRequest?: (draft: unknown) => Promise<AttentionOutcome>,
  extra: Partial<InboundOptions> = {},
) {
  const events: AgentEvent[] = [];
  const written: Array<Record<string, unknown>> = [];
  const rpc = createRpcClient((frame) => written.push(JSON.parse(frame)));
  const handle = createInboundHandler(
    rpc,
    {
      attention: () =>
        onRequest
          ? {
              canAsk: true,
              interactive: true,
              onNoAnswer: 'deny',
              onRequest: onRequest as never,
            }
          : undefined,
      ...extra,
    },
    (event) => events.push(event),
  );
  return { handle, events, written };
}

test('inbound — with nobody to ask, a permission request is REFUSED, never left hanging', async () => {
  const { handle, written } = inbound(undefined);
  await handle(permission(7));
  assert.deepEqual(written[0]?.['result'], { outcome: { outcome: 'selected', optionId: 'no' } });
});

test('inbound — an approval is answered with the matching native option', async () => {
  const { handle, written } = inbound(async () => ({ type: 'approved' }));
  await handle(permission(8));
  assert.deepEqual(written[0]?.['result'], { outcome: { outcome: 'selected', optionId: 'yes' } });
});

test('inbound — a throwing attention hook still answers, with a refusal', async () => {
  const { handle, written } = inbound(async () => {
    throw new Error('router down');
  });
  await handle(permission(9));
  assert.deepEqual(written[0]?.['result'], { outcome: { outcome: 'selected', optionId: 'no' } });
});

test('inbound — a marker returning [] suppresses the raw fallback, even composed with others', async () => {
  const { handle, events } = inbound(undefined, {
    markers: [
      () => null,
      // "Recognised, ignore": with a second marker present this verdict must
      // survive composition instead of collapsing back to an unrecognised frame.
      () => [],
    ],
  });
  await handle({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { update: { sessionUpdate: 'vendor_thing', payload: 1 } },
  });
  assert.deepEqual(events, []);
});

test('inbound — a throwing marker loses only its own verdict, not the frame', async () => {
  const { handle, events } = inbound(undefined, {
    markers: [
      () => {
        throw new Error('marker boom');
      },
      () => [{ type: 'notice', level: 'info', message: 'recognised' }],
    ],
  });
  await handle({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { update: { sessionUpdate: 'vendor_thing', payload: 1 } },
  });
  assert.deepEqual(events, [{ type: 'notice', level: 'info', message: 'recognised' }]);
});

test('inbound — a form ask is cancelled when its mapping throws, never left hanging', async () => {
  const { handle, written } = inbound(async () => ({ type: 'submitted', values: {} }), {
    elicitations: {
      ask: () => {
        throw new Error('unparsable form');
      },
    },
  });
  await handle({ jsonrpc: '2.0', id: 11, method: 'elicitation/create', params: { message: 'Q' } });
  assert.deepEqual(written[0]?.['result'], { action: 'cancel' });
});

test('inbound — a form ask to a wrapper with no form channel is still answered, as cancel', async () => {
  const { handle, written } = inbound(async () => ({ type: 'submitted', values: {} }));
  await handle({ jsonrpc: '2.0', id: 12, method: 'elicitation/create', params: { message: 'Q' } });
  assert.deepEqual(written[0]?.['result'], { action: 'cancel' });
});

test('inbound — child frames are tagged with their agentId by the transport, not the wrapper', async () => {
  const { handle, events } = inbound(undefined, {
    subagents: {
      method: 'vendor/child_update',
      frame: () => ({
        agentId: 'child-9',
        events: [
          { type: 'subagent.started', agentId: 'child-9' },
          { type: 'text.delta', text: 'from the child' },
          { type: 'usage', contextTokens: 10 },
        ],
      }),
    },
  });
  await handle({
    jsonrpc: '2.0',
    method: 'vendor/child_update',
    params: { childSessionId: 'child-9', type: 'update' },
  });
  assert.deepEqual(events, [
    { type: 'subagent.started', agentId: 'child-9' },
    { type: 'text.delta', text: 'from the child', agentId: 'child-9' },
    // Session-level readings are not re-owned by the child.
    { type: 'usage', contextTokens: 10 },
  ]);
});

test('inbound — a notification becomes events; an unknown agent request gets an empty reply', async () => {
  const { handle, events, written } = inbound(undefined);
  await handle({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } } },
  });
  assert.deepEqual(events, [{ type: 'text.delta', text: 'hi' }]);
  await handle({ jsonrpc: '2.0', id: 3, method: 'fs/read_text_file', params: {} });
  assert.deepEqual(written[0], { jsonrpc: '2.0', id: 3, result: {} });
});

test('eventsFromUpdate — preserves kind/locations, forwards in_progress updates, and handles cancelled/diff content', () => {
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc_1',
      title: 'read',
      kind: 'read',
      status: 'pending',
      locations: [],
      rawInput: {},
    }),
    [
      {
        type: 'tool.call',
        id: 'tc_1',
        name: 'read',
        title: 'read',
        kind: 'read',
        activity: { operation: 'read', nativeName: 'read' },
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_1',
      status: 'in_progress',
      kind: 'read',
      title: 'read',
      locations: [{ path: '/work/.env', line: 2 }],
      rawInput: { filePath: '/work/.env' },
    }),
    [
      {
        type: 'tool.call',
        id: 'tc_1',
        name: 'read',
        input: { filePath: '/work/.env' },
        title: 'read',
        kind: 'read',
        locations: [{ path: '/work/.env', line: 2 }],
        activity: {
          operation: 'read',
          nativeName: 'read',
          input: { filePath: '/work/.env' },
          subject: { type: 'file', path: '/work/.env', line: 2 },
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_1',
      status: 'completed',
      title: 'work/.env',
      content: [{ type: 'diff', path: '/work/.env', oldText: 'a', newText: 'b' }],
      rawOutput: { output: 'updated' },
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_1',
        status: 'ok',
        title: 'work/.env',
        result: {
          output: 'updated',
          content: [{ type: 'diff', path: '/work/.env', oldText: 'a', newText: 'b' }],
        },
        activity: {
          operation: 'other',
          content: [
            {
              type: 'diff',
              change: {
                path: '/work/.env',
                change: 'edit',
                unified:
                  'Index: /work/.env\n===================================================================\n--- /work/.env\n+++ /work/.env\n@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n',
                addedLines: 1,
                removedLines: 1,
              },
            },
            { type: 'text', text: 'updated' },
          ],
          changes: [
            {
              path: '/work/.env',
              change: 'edit',
              unified:
                'Index: /work/.env\n===================================================================\n--- /work/.env\n+++ /work/.env\n@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n',
              addedLines: 1,
              removedLines: 1,
            },
          ],
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_2',
      status: 'cancelled',
      title: 'Cancelled by user',
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_2',
        status: 'declined',
        title: 'Cancelled by user',
        activity: { operation: 'other' },
      },
    ],
  );
});

test('eventsFromUpdate — metadata-only rawOutput keeps its content text (OpenCode v2 ACP shape)', () => {
  // Current OpenCode ACP puts the tool's text in `content` and ships
  // `rawOutput` as metadata alone. The result must carry both, or the
  // transcript shows `{metadata:{…}}` instead of what the tool produced.
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_read',
      status: 'completed',
      title: 'read',
      content: [{ type: 'content', content: { type: 'text', text: '1: hello-acp-probe-123' } }],
      rawOutput: { metadata: { truncated: false } },
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_read',
        status: 'ok',
        title: 'read',
        result: {
          metadata: { truncated: false },
          content: [{ type: 'content', content: { type: 'text', text: '1: hello-acp-probe-123' } }],
        },
        activity: {
          operation: 'other',
          content: [{ type: 'text', text: '1: hello-acp-probe-123' }],
        },
      },
    ],
  );

  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_shell',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'hello-acp-probe-123\n' } }],
      rawOutput: { metadata: { status: 'completed', truncated: false, exit: 0 } },
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_shell',
        status: 'ok',
        result: {
          metadata: { status: 'completed', truncated: false, exit: 0 },
          content: [{ type: 'content', content: { type: 'text', text: 'hello-acp-probe-123\n' } }],
        },
        activity: {
          operation: 'other',
          facts: [{ label: 'Exit code', value: '0', mono: true }],
          content: [{ type: 'text', text: 'hello-acp-probe-123\n' }],
        },
      },
    ],
  );
});

test('eventsFromUpdate — rawOutput that already carries its text wins over duplicate content', () => {
  // Older agents repeat the same text in both places; keep the rawOutput
  // verbatim rather than merging a duplicate copy of the content into it.
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_dup',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'hi-acp' } }],
      rawOutput: { output: 'hi-acp', metadata: { output: 'hi-acp', exit: 0, truncated: false } },
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_dup',
        status: 'ok',
        result: { output: 'hi-acp', metadata: { output: 'hi-acp', exit: 0, truncated: false } },
        activity: {
          operation: 'other',
          facts: [{ label: 'Exit code', value: '0', mono: true }],
          content: [{ type: 'text', text: 'hi-acp' }],
        },
      },
    ],
  );
});

test('eventsFromUpdate — usage_update carries a USD cost', () => {
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'usage_update',
      used: 88_035,
      size: 200_000,
      cost: { amount: 0.0123, currency: 'USD' },
    }),
    [{ type: 'usage', contextTokens: 88_035, contextWindow: 200_000, costUsd: 0.0123 }],
  );

  // A non-USD amount cannot ride `costUsd` without an invented exchange rate.
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'usage_update',
      used: 10,
      size: 100,
      cost: { amount: 5, currency: 'EUR' },
    }),
    [{ type: 'usage', contextTokens: 10, contextWindow: 100 }],
  );
});

test('turnEndEvents — prompt-reply usage keeps cache-write and thought tokens', () => {
  assert.deepEqual(
    turnEndEvents({
      jsonrpc: '2.0',
      id: 3,
      result: {
        stopReason: 'end_turn',
        usage: {
          inputTokens: 227,
          outputTokens: 60,
          cachedReadTokens: 87_808,
          cachedWriteTokens: 512,
          thoughtTokens: 56,
          totalTokens: 88_095,
        },
      },
    }),
    [
      {
        type: 'turn.completed',
        stopReason: 'end_turn',
        usage: {
          inputTokens: 227,
          outputTokens: 60,
          cachedInputTokens: 87_808,
          cacheWriteTokens: 512,
          reasoningTokens: 56,
        },
      },
    ],
  );
});

test('eventsFromUpdate — ACP compaction updates and declared vendor markers become one lifecycle', () => {
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'in_progress' }),
    [{ type: 'compaction', status: 'started' }],
  );
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'compaction_update', compactionId: 'c1', status: 'completed' }),
    [{ type: 'compaction', status: 'completed' }],
  );
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'c1',
      content: { type: 'text', text: 'x' },
    }),
    [],
  );
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'compaction_update',
      compactionId: 'c2',
      status: 'failed',
      error: 'nothing to compact',
    }),
    [
      { type: 'compaction', status: 'failed' },
      { type: 'error', message: 'nothing to compact' },
    ],
  );
  assert.deepEqual(
    eventsFromUpdate(
      { sessionUpdate: 'session_info_update', _meta: { vendor: { status: 'completed' } } },
      (update) => {
        const meta = update['_meta'];
        if (typeof meta !== 'object' || meta === null || !('vendor' in meta)) return null;
        return [{ type: 'compaction', status: 'completed' }] as AgentEvent[];
      },
    ),
    [{ type: 'compaction', status: 'completed' }],
  );
});

// Pinned regression: a harness-supplied kind naming an Object.prototype member
// must take the generic raw fallback, not an inherited handler.
test('eventsFromUpdate — Object.prototype kinds fall back to raw', () => {
  for (const sessionUpdate of ['constructor', 'toString', '__proto__']) {
    assert.deepEqual(eventsFromUpdate({ sessionUpdate }), [
      { type: 'raw', transport: 'acp', payload: { sessionUpdate } },
    ]);
  }
});

test('inbound — closing the handler cancels a pending question dispatch', async () => {
  let called = false;
  const events: AgentEvent[] = [];
  const written: Array<Record<string, unknown>> = [];
  const rpc = createRpcClient((frame) => written.push(JSON.parse(frame)));
  const handle = createInboundHandler(
    rpc,
    {
      attention: () => ({
        canAsk: true,
        interactive: true,
        onNoAnswer: 'deny',
        onRequest: async () => {
          called = true;
          return new Promise<AttentionOutcome>(() => {});
        },
      }),
      question: { map: () => ({ kind: 'question', title: 'Which?', canDefer: false }) },
    },
    (event) => events.push(event),
  );
  await handle({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { update: { sessionUpdate: 'question' } },
  });
  for (let i = 0; i < 20 && !called; i += 1) await Promise.resolve();
  assert.equal(called, true);
  await handle.close();
  assert.deepEqual(events, []);
  assert.deepEqual(written, []);
});

test('eventsFromUpdate — terminal tool_call frames (history replay) become tool.result', () => {
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc_replay',
      title: 'Shell: ls',
      kind: 'execute',
      status: 'completed',
      rawInput: { command: 'ls' },
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    }),
    [
      {
        type: 'tool.result',
        id: 'tc_replay',
        status: 'ok',
        name: 'Shell: ls',
        title: 'Shell: ls',
        input: { command: 'ls' },
        kind: 'execute',
        result: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
        activity: {
          operation: 'shell',
          nativeName: 'Shell: ls',
          input: { command: 'ls' },
          subject: { type: 'command', command: 'ls' },
          content: [{ type: 'text', text: 'ok' }],
        },
      },
    ],
  );

  const failed = eventsFromUpdate({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_replay_fail',
    title: 'Shell: false',
    status: 'failed',
    rawOutput: { output: 'boom' },
  });
  assert.equal(failed[0]?.type, 'tool.result');
  assert.equal((failed[0] as { status: string }).status, 'failed');

  // Non-terminal tool_call frames still open a running block.
  assert.deepEqual(
    eventsFromUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tc_live', title: 'read', status: 'pending' }),
    [
      {
        type: 'tool.call',
        id: 'tc_live',
        name: 'read',
        title: 'read',
        activity: { operation: 'other', nativeName: 'read' },
      },
    ],
  );
});

test('eventsFromUpdate — non-terminal tool_call_update content becomes tool.progress', () => {
  // Command Code relays subagent_progress as a status-less tool_call_update
  // carrying only content; dropping it made child work invisible.
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_progress',
      content: [{ type: 'content', content: { type: 'text', text: 'grep(pattern)' } }],
    }),
    [{ type: 'tool.progress', id: 'tc_progress', output: 'grep(pattern)' }],
  );

  // Metadata and content together keep both updates, in order.
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_progress',
      status: 'in_progress',
      title: 'read',
      content: [
        { type: 'content', content: { type: 'text', text: 'one' } },
        { type: 'text', text: 'two' },
      ],
    }),
    [
      {
        type: 'tool.call',
        id: 'tc_progress',
        name: 'read',
        title: 'read',
        activity: { operation: 'other', nativeName: 'read' },
      },
      { type: 'tool.progress', id: 'tc_progress', output: 'one\ntwo' },
    ],
  );

  // A diff-only update without metadata stays ignored (no text to stream).
  assert.deepEqual(
    eventsFromUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_diff',
      status: 'in_progress',
      content: [{ type: 'diff', path: '/work/a.ts', newText: 'x' }],
    }),
    [],
  );
});

test('markersOf — per-process marker factories run alongside static markers', () => {
  const staticMarker = () => null;
  const compactMarker = () => null;
  let created = 0;
  const markers = markersOf({
    compact: { marker: compactMarker },
    markers: [staticMarker],
    markersFor: () => {
      created += 1;
      return [() => [{ type: 'notice', level: 'info', message: `process-${created}` }]];
    },
  });
  assert.equal(created, 1);
  assert.equal(markers.length, 3);
  assert.equal(markers[0], compactMarker);
  assert.equal(markers[1], staticMarker);
  assert.deepEqual(markers[2]?.({}), [{ type: 'notice', level: 'info', message: 'process-1' }]);
});

test('replyErrorMessage and config adoption/effort helpers are shared across ACP paths', () => {
  assert.equal(replyErrorMessage({ code: -1, message: 'nope' }), 'nope');
  assert.equal(replyErrorMessage({ code: -1 }), '{"code":-1}');
  assert.equal(replyErrorMessage(undefined), 'undefined');

  const map = (source: unknown) => configOptionsFromAcp(source, { excludeModel: true, excludeMode: true });
  const adoption = createConfigAdoption(map, map({ configOptions: opencodeConfigOptions() }));
  assert.deepEqual(
    adoption.options.map((option) => option.id),
    ['effort'],
  );
  assert.equal(adoption.thoughtOption?.id, 'effort');

  const adopted = adoption.adopt({ configOptions: opencodeConfigOptions('high') });
  assert.deepEqual(
    adopted?.map((option) => option.id),
    ['effort'],
  );
  assert.equal(adoption.thoughtOption?.current, 'high');
  assert.equal(adoption.adopt({}), undefined, 'no replacement list leaves current options intact');
  assert.equal(adoption.thoughtOption?.current, 'high');

  adoption.dropThought();
  assert.equal(adoption.thoughtOption, undefined);
  assert.deepEqual(adoption.options, []);

  const thought = {
    id: 'effort',
    name: 'Effort',
    category: 'thought' as const,
    type: 'select' as const,
    current: 'high',
    choices: [{ value: 'high', name: 'High' }],
  };
  assert.equal(thoughtOptionOffers(undefined, 'high'), false);
  assert.equal(thoughtOptionOffers(thought, 'high'), true);
  assert.equal(thoughtOptionOffers(thought, 'low'), false);
  const { choices: _choices, ...withoutChoices } = thought;
  assert.equal(thoughtOptionOffers(withoutChoices, 'any'), true, 'no advertised choices allows any');
  assert.equal(
    thoughtOptionOffers({ ...thought, choices: [] }, 'any'),
    true,
    'empty choices are treated like no choices',
  );
});

test('processOptionsFromHarness shares process-option mapping between runAcp and openAcpSession', () => {
  const questionField = () => undefined;
  const markersFor = () => [() => []];
  const taskLiveness = { pidFromUpdate: () => null, isAlive: () => true, pollMs: 5 };
  const subagents = { method: 'x/child', frame: () => null };
  const elicitations = { capabilities: { form: {} }, ask: () => null };
  const mapConfigOptions = () => [];
  const tools = { classify: () => undefined };
  const onStderr = () => {};
  const attention = () => undefined;

  const options = processOptionsFromHarness(
    {
      argv: ['tool', 'acp'],
      modes: { set: { method: 'session/set_mode', params: () => ({}) } },
      modeLaunchArgs: { bypass: { args: ['--bypass'] } },
      forkMethod: { method: 'session/fork', params: () => ({}) },
      modeMap: { bypass: 'bypass' },
      clientMeta: { ext: true },
      mapConfigOptions,
      question: null,
      permissionFields: { detail: questionField },
      compact: { prompt: '/compact', marker: () => null },
      markers: [() => null],
      markersFor,
      taskLiveness,
      subagents,
      elicitations,
      cancel: true,
      onStderr,
      tools,
    },
    {
      argv: ['tool', 'acp'],
      permissionMode: 'bypass',
      cwd: '/workspace',
      env: { KEEP: '1' },
      attention,
    },
  );

  assert.deepEqual(options.argv, ['tool', 'acp', '--bypass']);
  assert.equal(options.cwd, '/workspace');
  assert.deepEqual(options.env, { KEEP: '1' });
  assert.equal(options.onStderr, onStderr);
  assert.equal(options.question, null);
  assert.equal(options.permissionFields?.detail, questionField);
  assert.equal(options.taskLiveness, taskLiveness);
  assert.equal(options.subagents, subagents);
  assert.equal(options.elicitations, elicitations);
  assert.equal(options.mapConfigOptions, mapConfigOptions);
  assert.equal(options.tools, tools);
  assert.equal(options.attention, attention);
  assert.equal(options.markers?.length, 3);
  assert.equal(options.markers?.[0]?.({}), null);
});
