import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx, createDefaultSqlDriver } from '@dirijen/platform';
import { type AgentAdapter, type AgentSession, CONTRACT_VERSION, type Session } from '@dirijen/protocol';
import { createAttentionRouter } from '../src/attention.ts';
import { createBus } from '../src/bus.ts';
import { createPolicy } from '../src/policy.ts';
import { createDirijen, createDirijenReadOnly } from '../src/runtime.ts';
import {
  assertKnownEffort,
  assertKnownMode,
  assertLaunchable,
  requireDeclared,
} from '../src/sessions/session/guards.ts';
import { createHandlePool } from '../src/sessions/session/handles.ts';
import { resolveSessionMcp, seedSessionMcpStatus } from '../src/sessions/session/mcp.ts';
import { mergeSignals } from '../src/sessions/session/turn.ts';
import { createSessions } from '../src/sessions/sessions.ts';
import { createStore } from '../src/store.ts';

function makeSession(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    adapterId: 'a1',
    parentSessionId: null,
    cwd: '/w',
    state: 'idle',
    createdAt: 1,
    updatedAt: 1,
    nativeId: null,
    pendingAttention: [],
    commands: [],
    forkFrom: null,
    generation: 1,
    availableModes: [],
    availableEfforts: [],
    lastSeq: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    ...overrides,
  };
}

function makeAdapter(id: string, overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    contract: CONTRACT_VERSION,
    id,
    name: id,
    tier: 'T0',
    capabilities: {
      streaming: true,
      resume: true,
      mcp: true,
      images: false,
      commands: true,
      config: true,
      modes: true,
      selectModel: true,
      fork: true,
      compact: true,
    },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      outcomes: ['approved', 'rejected', 'answers', 'cancelled'],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    probe: async () => ({ installed: true, binary: id, version: '1.0', auth: { state: 'unknown' } }),
    async *run() {
      yield { type: 'text.delta', text: 'ok' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    ...overrides,
  };
}

test('attention router restores counter, rejects self-answer, times out, aborts, releases, and expires', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-att-cov-'));
  const ctx = createCtx();
  const store = createStore(ctx, { dir });
  await store.load();
  try {
    const s = makeSession('ses_att', { pendingAttention: ['att_41'] });
    store.putSession(s);
    store.putRequest({
      phase: 'pending',
      request: {
        id: 'att_41',
        sessionId: 'ses_att',
        generation: 1,
        kind: 'permission',
        title: 'Restored ask',
        canDefer: false,
        createdAt: 1,
      },
    });

    const bus = createBus({ now: () => 1 });
    const router = createAttentionRouter({ ctx, store, bus, policy: createPolicy() });

    // Self-answer from same session rejected
    assert.equal(
      router.answer('ses_att', 'att_41', 1, { type: 'approved' }, 'session:ses_att'),
      'not_permitted',
    );
    // release on active request settles it
    router.release('att_41', { type: 'rejected' });
    assert.equal(store.getRequest('att_41')?.phase, 'answered');
    // Pending listing, get, filtered list, & release non-pending
    assert.equal(router.get('att_41')?.request.id, 'att_41');
    assert.equal(router.list({ pending: false, kind: 'permission' }).length, 1);
    assert.equal(router.pending(s.id).length, 0);
    assert.equal(router.pending().length, 0);
    router.release('att_41');

    // Two pending requests exercise list().sort((a, b) => ...)
    const rList1 = router.raise({
      sessionId: s.id,
      adapterId: s.adapterId,
      parentSessionId: null,
      generation: s.generation,
      draft: { kind: 'permission', title: 'Sort 1', canDefer: false },
    });
    const rList2 = router.raise({
      sessionId: s.id,
      adapterId: s.adapterId,
      parentSessionId: null,
      generation: s.generation,
      draft: { kind: 'permission', title: 'Sort 2', canDefer: false },
    });
    assert.equal(router.list({ sessionId: s.id }).length, 2);
    router.release(rList1.id);
    router.release(rList2.id);

    // Timeout expiration
    const rTimeout = router.raise({
      sessionId: s.id,
      adapterId: s.adapterId,
      parentSessionId: null,
      generation: s.generation,
      draft: { kind: 'permission', title: 'Time me out', canDefer: false },
    });
    const timedOut = await router.awaitAnswer(rTimeout.id, {
      interactive: true,
      onNoAnswer: 'deny',
      timeoutMs: 10,
    });
    assert.equal(timedOut.type, 'rejected');

    // Signal abort expiration
    const ac = new AbortController();
    const rAbort = router.raise({
      sessionId: s.id,
      adapterId: s.adapterId,
      parentSessionId: null,
      generation: s.generation,
      draft: { kind: 'permission', title: 'Abort me', canDefer: false },
    });
    const pAbort = router.awaitAnswer(rAbort.id, {
      interactive: true,
      onNoAnswer: 'deny',
      signal: ac.signal,
    });
    ac.abort();
    assert.equal((await pAbort).type, 'cancelled');

    // Also already-aborted signal
    const rPreAborted = router.raise({
      sessionId: s.id,
      adapterId: s.adapterId,
      parentSessionId: null,
      generation: s.generation,
      draft: { kind: 'permission', title: 'Pre-aborted', canDefer: false },
    });
    const pPreAborted = router.awaitAnswer(rPreAborted.id, {
      interactive: true,
      onNoAnswer: 'deny',
      signal: AbortSignal.abort(),
    });
    assert.equal((await pPreAborted).type, 'cancelled');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('handlePool & resolveSessionMcp cover missing openSession, non-resumable nativeId, close error, and mcp error paths', async () => {
  const ctx = createCtx();
  const pool = createHandlePool(ctx, undefined, { isPinned: () => false });
  const sesNoNative = makeSession('s1');
  const sesWithNative = makeSession('s2', { nativeId: 'nat_1' });

  await assert.rejects(() => pool.ensure(sesNoNative, makeAdapter('no-sess')), /has no long-lived session/);
  await assert.rejects(
    () =>
      pool.ensure(
        sesWithNative,
        makeAdapter('no-res', {
          capabilities: { streaming: false, resume: false, mcp: false, images: false },
          openSession: async () => ({ nativeId: null, async *send() {}, async close() {} }),
        }),
      ),
    /cannot resume, so its live session cannot be reopened/,
  );

  // handle.close() throwing is logged, never crashes
  const failingCloseSession = makeAdapter('fail-close', {
    openSession: async () => ({
      nativeId: null,
      async *send() {},
      async close() {
        throw new Error('close exploded');
      },
    }),
  });
  await pool.ensure(sesNoNative, failingCloseSession);
  await pool.close('s1');

  // sanitizeSpecTarget bad URL + args + no command + throwing listMcpServers/mcpServers + preserve runtime
  const seeded = seedSessionMcpStatus([
    { name: 'bad-url', transport: 'http', url: 'not a valid url?token=x' },
    { name: 'npx-tool', transport: 'stdio', command: '/usr/bin/npx', args: ['serve'] },
    { name: 'no-cmd', transport: 'stdio' },
  ]);
  assert.equal(seeded?.[0]?.target, 'not a valid url');
  assert.equal(seeded?.[1]?.target, 'npx serve');
  assert.equal(seeded?.[2]?.target, undefined);

  const bus = createBus({ now: () => 1 });
  const dirty: Session[] = [];
  const resolved = await resolveSessionMcp({
    session: makeSession('s_mcp', {
      mcpStatus: [{ name: 'live-rt', status: 'connected', source: 'runtime' }],
    }),
    adapter: makeAdapter('a_mcp', {
      listMcpServers: async () => {
        throw new Error('config mcp err');
      },
    }),
    handle: undefined,
    bus,
    lifecycle: {
      touch: (s: Session) => dirty.push(s),
    } as never,
    log: ctx.log,
    refresh: true,
  });
  assert.equal(resolved.length, 1);
  assert.equal(dirty.length, 0);

  // Also handle.mcpServers throwing
  await resolveSessionMcp({
    session: makeSession('s_mcp2'),
    adapter: makeAdapter('a_mcp2'),
    handle: {
      nativeId: null,
      async *send() {},
      async close() {},
      mcpServers: async () => {
        throw new Error('live mcp err');
      },
    },
    bus,
    lifecycle: { touch: (s: Session) => dirty.push(s) } as never,
    log: ctx.log,
  });

  // Cover guards.ts effort branch
  const effortAdapter = makeAdapter('eff', {
    capabilities: { streaming: false, resume: false, mcp: false, images: false, effort: true },
    effortLevels: () => [{ id: 'high', name: 'High' }],
  });
  assert.throws(
    () => assertLaunchable(effortAdapter, { adapterId: 'eff', cwd: '/w', effort: 'bad' }),
    /not a thinking\/effort level/,
  );
  assert.throws(() => assertKnownEffort(effortAdapter, 'bad', makeSession('s_ef')), /for this model/);
  const modeAdapter = makeAdapter('md', {
    permissionModes: () => [{ id: 'safe', name: 'Safe' }],
  });
  assert.throws(() => assertKnownMode(modeAdapter, 'unsafe'), /not a mode/);
  assert.throws(() => requireDeclared(effortAdapter, 'compact', 'compact'), /cannot compact/);
  assert.equal(mergeSignals(AbortSignal.abort(), new AbortController().signal).aborted, true);
  {
    const cA = new AbortController();
    const cB = new AbortController();
    const sA = mergeSignals(cA.signal, cB.signal);
    cA.abort();
    assert.equal(sA.aborted, true);
  }
  {
    const cA = new AbortController();
    const cB = new AbortController();
    const sB = mergeSignals(cA.signal, cB.signal);
    cB.abort();
    assert.equal(sB.aborted, true);
  }
});

test('facade, runtime, models, reducer, turn, and sessions cover full lifecycle and edge paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-rt-full-'));
  try {
    let modelListThrows = true;
    let listCommandsThrows = true;
    let quotaThrows = false;
    let quotaHook: (() => void) | undefined;
    const loginOk = true;
    let rolledBack = false;
    const steered: string[] = [];

    const mockSession: AgentSession = {
      nativeId: 'nat_open',
      async bootstrap() {
        return [
          {
            type: 'session.started',
            sessionId: 'nat_open',
            availableModels: [{ id: 'learned-m', contextWindow: 8000 }],
          },
          {
            type: 'config',
            options: [
              {
                id: 'thought',
                name: 'Thought',
                category: 'thought',
                type: 'select',
                current: 'medium',
                choices: [
                  { value: 'low', name: 'Low' },
                  { value: 'medium', name: 'medium' },
                ],
              },
              { id: 'flag', name: 'Flag', type: 'boolean', current: true },
              { id: 'note', name: 'Note', type: 'text', current: 'hi' },
              { id: 'weird', name: 'Weird', type: 'bogus' as 'text', current: 'x' },
            ],
          },
        ];
      },
      async *send(opts) {
        yield { type: 'turn.started', turnId: 'nat_turn_1' };
        if (opts.prompt === 'fail-bg') {
          throw new Error('background turn exploded');
        }
        if (opts.prompt === 'block-and-answer') {
          const out = await opts.attention?.onRequest?.({
            kind: 'permission',
            title: 'Allow action?',
            canDefer: false,
          });
          yield { type: 'text.delta', text: `perm:${out?.type}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }
        if (opts.prompt === 'turn-end-ask') {
          await opts.attention?.onRequest?.({
            kind: 'question',
            title: 'Deferred?',
            behaviour: 'turn-ending',
            canDefer: true,
          });
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }
        if (opts.prompt === 'hold-sub') {
          yield { type: 'subagent.started', agentId: 'sub_orphan', title: 'Child' };
          await new Promise((r) => setTimeout(r, 150));
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }
        if (opts.prompt === 'hang') {
          await new Promise((_r) => setTimeout(_r, 200));
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }
        if (opts.prompt === 'text-thought') {
          yield {
            type: 'config',
            options: [{ id: 'thought', name: 'Thought', category: 'thought', type: 'text', current: 'high' }],
          };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
          return;
        }
        yield { type: 'text.delta', text: `reply:${opts.prompt}` };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
      async interrupt() {
        throw new Error('interrupt failed');
      },
      async rollback() {
        rolledBack = true;
      },
      async mcpServers() {
        return [{ name: 'live-mcp', status: 'connected', source: 'runtime' as const }];
      },
      async *shell() {
        yield { type: 'task.started', taskId: 'tk1', command: 'ls' };
      },
      async stopTask() {},
      async close() {},
    };

    const adapterFull = makeAdapter('full', {
      capabilities: {
        streaming: true,
        resume: true,
        mcp: true,
        images: false,
        commands: true,
        config: true,
        modes: true,
        selectModel: true,
        fork: true,
        compact: true,
        shell: true,
        tasks: true,
        rollback: true,
      },
      models: async () => {
        if (modelListThrows) throw new Error('model list down');
        return [{ id: 'cat-m', contextWindow: 16000, default: true }];
      },
      quota: async () => {
        if (quotaThrows) throw new Error('quota err');
        quotaHook?.();
        await new Promise((r) => setTimeout(r, 15));
        return [{ status: 'allowed', limitType: 'daily', usedPercent: 20 }];
      },
      login: async () => ({ ok: loginOk, detail: 'browser' }),
      listCommands: async () => {
        if (listCommandsThrows) throw new Error('cmd fail');
        return [{ name: 'help', description: 'Help' }];
      },
      listMcpServers: async () => [
        { name: 'cfg-mcp', status: 'configured', source: 'config', scope: 'user' },
      ],
      listNativeSessions: async () => [{ nativeId: 'nat_old', cwd: dir, updatedAt: 1, title: 'Old' }],
      steer: async (_sid, txt) => {
        steered.push(txt);
      },
      openSession: async () => mockSession,
    });

    const rt = await createDirijen({
      adapters: [adapterFull],
      stateDir: dir,
      interactive: false,
      maxOpenHandles: 1,
      idleHandleTtlMs: 1,
      historyLimit: 6,
    });

    // Adapters facade: models throws -> returns [], quota error + mid-flight cache invalidation, login ok + missing login, listNative, commands, mcpServers
    assert.deepEqual(await rt.adapters.models('full'), []);
    quotaThrows = true;
    assert.deepEqual(await rt.adapters.quota('full'), []);
    quotaThrows = false;
    quotaHook = () => {
      void rt.adapters.register(adapterFull);
    };
    assert.equal((await rt.adapters.quota('full')).length, 1);
    quotaHook = undefined;
    assert.equal((await rt.adapters.quota('full')).length, 1);
    await rt.adapters.list();
    assert.equal((await rt.adapters.listNative('full')).length, 1);
    await assert.rejects(() => rt.adapters.commands('full'), /cmd fail/);
    listCommandsThrows = false;
    // The harness lists one command; it compacts, so `/compact` joins it.
    assert.equal((await rt.adapters.commands('full')).at(-1)?.name, 'compact');
    assert.equal((await rt.adapters.mcpServers('full')).length, 1);
    const loginRes = await rt.adapters.login('full');
    assert.equal(loginRes.ok, true);
    await rt.adapters.register(
      makeAdapter('bare', {
        listNativeSessions: async () => [],
        capabilities: {
          streaming: true,
          resume: false,
          mcp: false,
          images: false,
          rollback: true,
        },
      }),
    );
    await rt.adapters.register(
      makeAdapter('slow-hang', {
        async *run(o) {
          await new Promise((r) => setTimeout(r, 80));
          if (!o.signal?.aborted) yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
      }),
    );
    await rt.adapters.list();
    await assert.rejects(() => rt.adapters.login('bare'), /has no login flow/);
    // importNative refuses when capabilities.resume is false (sessions.ts:756-760)
    await assert.rejects(() => rt.sessions.importNative('bare', 'nat_x', { cwd: dir }), /cannot resume/);

    // Policy facade
    rt.policy.add([{ action: 'allow_once', match: { tool: 'bash' } }]);
    const explained = await rt.policy.explain({ kind: 'permission', tool: 'bash' });
    assert.equal(explained.action, 'allow_once');

    // Empty resumeLatest throws SESSION_NOT_FOUND
    await assert.rejects(() => rt.sessions.resumeLatest({}), /there is no session to continue/);

    // Create session & prepare with succeeding listCommands + warmup (covers config text/bool/bogus + learned model + contextWindow seed)
    modelListThrows = false;
    listCommandsThrows = false;
    const s1 = await rt.sessions.create({ adapterId: 'full', cwd: dir });
    await rt.sessions.prepare(s1.id, { warmup: true });
    assert.equal(s1.activeEffort, 'medium');
    assert.equal(s1.usage?.contextWindow, 16000);

    // assertConfigValue checks boolean, text, and unsupported option types before setConfig
    await rt.sessions.setEffort(s1.id, 'low');
    await rt.sessions.prompt(s1.id, 'with-effort');
    const sModel = await rt.sessions.create({ adapterId: 'full', cwd: dir, model: 'cat-m' });
    await rt.sessions.prepare(sModel.id);
    await assert.rejects(() => rt.sessions.setConfig(s1.id, 'flag', 'not-bool'), /takes true or false/);
    await assert.rejects(() => rt.sessions.setConfig(s1.id, 'note', true), /takes text/);
    await assert.rejects(() => rt.sessions.setConfig(s1.id, 'thought', 'bad-choice'), /not a choice/);
    await assert.rejects(() => rt.sessions.setConfig(s1.id, 'weird', 'x'), /unsupported config option type/);
    await assert.rejects(
      () => rt.sessions.setConfig(s1.id, 'thought', 'low'),
      /cannot change configuration live/,
    );
    await rt.sessions.prompt(s1.id, 'text-thought');

    // Prepare with failing warmup & failing listCommands caught cleanly (sessions.ts:877-881, 920)
    await rt.adapters.register(
      makeAdapter('bad-warmup', {
        listCommands: async () => {
          throw new Error('cmd prepare fail');
        },
        openSession: async () => {
          throw new Error('warmup open fail');
        },
      }),
    );
    const sBadWarm = await rt.sessions.create({ adapterId: 'bad-warmup', cwd: dir });
    await rt.sessions.prepare(sBadWarm.id, { warmup: true });

    // Blocking permission request answered live (turn.ts:246)
    const blockTurnPromise = rt.sessions.prompt(s1.id, 'block-and-answer', { interactive: true });
    await new Promise((r) => setTimeout(r, 15));
    const pendingBlk = await rt.attention.list({ sessionId: s1.id });
    assert.equal(pendingBlk.length, 1);
    await rt.attention.answer(s1.id, pendingBlk[0]!.id, pendingBlk[0]!.generation, { type: 'approved' });
    await blockTurnPromise;

    // Seed projectorCache for s1 before evicting past historyLimit=6 (sessions.ts:320)
    assert.ok((await rt.sessions.messages(s1.id)).length >= 1);
    for (let i = 0; i < 6; i += 1) await rt.sessions.prompt(s1.id, `evict_${i}`);
    assert.ok((await rt.sessions.messages(s1.id)).length >= 1);

    // Background prompt (`await: false`) error caught and logged (sessions.ts:495)
    void rt.sessions.prompt(s1.id, 'fail-bg', { await: false });
    await new Promise((r) => setTimeout(r, 15));

    // turn-ending ask settled via router.onSettled
    await rt.sessions.prompt(s1.id, 'turn-end-ask', { interactive: true });
    const reqs = await rt.attention.list({ sessionId: s1.id });
    assert.equal(reqs.length, 1);
    await rt.attention.answer(s1.id, reqs[0]!.id, reqs[0]!.generation, {
      type: 'answers',
      values: { q: 'yes' },
    });
    assert.equal((await rt.sessions.get(s1.id)).state, 'idle');

    // subagent still open when turn is interrupted -> closes open subagent & emits notice (turn.ts:336-338); also search/subscribe/recall/snapshot
    const subAbortTurn = rt.sessions.prompt(s1.id, 'hold-sub');
    await new Promise((r) => setTimeout(r, 20));
    await rt.sessions.interrupt(s1.id);
    await subAbortTurn.catch(() => undefined);
    // Re-prompt past historyLimit=6 to evict cached firstSeq and exercise projectedMessages cold rebuild (sessions.ts:322)
    for (let i = 0; i < 4; i += 1) await rt.sessions.prompt(s1.id, `p_${i}`);
    assert.ok((await rt.sessions.messages(s1.id)).length >= 1);
    assert.ok((await rt.sessions.messages(s1.id, { afterSeq: 0 })).length >= 1);
    assert.ok((await rt.sessions.search({ q: '' })).length >= 1);
    const subIter = rt.events.subscribe({ sessionId: s1.id })[Symbol.asyncIterator]();
    await subIter.return?.();
    assert.ok((await rt.sessions.recall(s1.id)).markdown.length > 0);
    const truncatedSnapshot = await rt.sessions.snapshot(s1.id);
    assert.ok(truncatedSnapshot.headSeq > 0);
    assert.equal(truncatedSnapshot.truncated, true, 'evicted session start is reported as truncated');
    assert.ok((await rt.events.agentHistory({ sessionId: s1.id })).length > 0);
    assert.ok((await rt.events.history({ sessionId: s1.id })).length > 0);
    assert.ok((await rt.events.lastSeq(s1.id)) > 0);

    // rollback on valid session, unknown turnId error, unsupported rollback with nativeId (turn.ts:572), and without nativeId
    const submitted = (await rt.events.history({ sessionId: s1.id })).find(
      (i) => i.event.type === 'prompt.submitted',
    );
    assert.ok(submitted);
    const knownTurnId = (submitted.event as { turnId: string }).turnId;
    await assert.rejects(() => rt.sessions.rollback(s1.id, 'no_such_turn'), /is not in session/);
    await rt.sessions.rollback(s1.id, knownTurnId);
    assert.equal(rolledBack, true);
    const sBare = await rt.sessions.create({ adapterId: 'bare', cwd: dir });
    await rt.sessions.prompt(sBare.id, 'hi');
    const bareSub = (await rt.events.history({ sessionId: sBare.id })).find(
      (i) => i.event.type === 'prompt.submitted',
    );
    assert.ok(bareSub);
    const bareTurnId = (bareSub.event as { turnId: string }).turnId;
    await assert.rejects(() => rt.sessions.rollback(sBare.id, bareTurnId), /no session that can roll back/);
    await assert.rejects(() => rt.sessions.nativeHistory(sBare.id), /cannot read its own history/);
    await assert.rejects(() => rt.sessions.resume(sBare.id), /cannot resume/);

    // shell, stopTask, mcpServers, resumeLatest, list filters (parentSessionId & needingAttention)
    await rt.sessions.shell(s1.id, 'ls');
    await rt.sessions.stopTask(s1.id, 'tk1');
    assert.ok((await rt.sessions.mcpServers(s1.id)).length >= 1);
    assert.equal((await rt.sessions.list({ needingAttention: true })).length, 0);
    assert.equal(
      (await rt.sessions.list({ parentSessionId: 'nonexistent', needingAttention: true })).length,
      0,
    );
    assert.equal(
      (await rt.sessions.list({ state: ['idle', 'working'], parentSessionId: null })).length >= 1,
      true,
    );
    assert.equal((await rt.sessions.resumeLatest({ adapterId: 'full' })).id, s1.id);

    // steer error when adapter/handle both lack steer (sessions.ts:633-637)
    const sSlow = await rt.sessions.create({ adapterId: 'slow-hang', cwd: dir });
    const slowTurn = rt.sessions.prompt(sSlow.id, 'go');
    await new Promise((r) => setTimeout(r, 15));
    await assert.rejects(() => rt.sessions.steer(sSlow.id, 'hi'), /does not support steer/);
    await rt.sessions.interrupt(sSlow.id);
    await slowTurn.catch(() => undefined);

    // steer fallback to adapter.steer + interrupt rejecting error caught + replaceActive/unregister active guard + maxOpenHandles=1 handlePool isPinned
    const hangPromise = rt.sessions.prompt(s1.id, 'hang');
    await new Promise((r) => setTimeout(r, 15));
    await rt.sessions.steer(s1.id, 'nudge');
    assert.deepEqual(steered, ['nudge']);
    // Open another session while s1 has a live turn with maxOpenHandles=1 -> hits handlePool isPinned (turn.ts:183-194)
    const sPin2 = await rt.sessions.create({ adapterId: 'full', cwd: dir });
    await rt.sessions.prepare(sPin2.id, { warmup: true });
    await assert.rejects(() => rt.adapters.register(adapterFull, { replaceActive: false }), /active session/);
    await assert.rejects(() => rt.adapters.unregister('full'), /has active sessions/);
    await rt.sessions.interrupt(s1.id);
    await hangPromise.catch(() => undefined);

    // Test read-only runtime while owning runtime holds state lock
    const ro = await createDirijenReadOnly({ stateDir: dir });
    assert.ok((await ro.sessions.list()).length >= 1);
    await ro.close();

    // Test forced unregister detaches active session
    await rt.adapters.unregister('full', { force: true });
    await rt.sessions.delete(sBare.id);

    // Create 66 sessions to trigger projectorCache LRU eviction (> MAX_CACHED_PROJECTORS=64)
    await rt.adapters.register(makeAdapter('lru'));
    for (let i = 0; i < 66; i += 1) {
      const s = await rt.sessions.create({ adapterId: 'lru', cwd: dir });
      await rt.sessions.messages(s.id);
    }

    await rt.close();

    // Reopen runtime to test startup recover() on orphaned working session & open running tasks/subagents
    const db = createDefaultSqlDriver().open(join(dir, 'dirijen.db'));
    const workingSes = makeSession('ses_recover', { state: 'working', adapterId: 'bare' });
    db.prepare('INSERT OR REPLACE INTO core_sessions (id, data_json, updated_at) VALUES (?, ?, ?)').run(
      'ses_recover',
      JSON.stringify(workingSes),
      1,
    );
    db.prepare(
      'INSERT OR REPLACE INTO core_events (seq, session_id, stream, event_type, data_json) VALUES (?, ?, ?, ?, ?)',
    ).run(
      9001,
      'ses_recover',
      'agent',
      'task.started',
      JSON.stringify({
        seq: 9001,
        at: 1,
        stream: 'agent',
        sessionId: 'ses_recover',
        adapterId: 'bare',
        turnId: 't_rec',
        event: { type: 'task.started', taskId: 'tk_rec', command: 'sleep' },
      }),
    );
    db.prepare(
      'INSERT OR REPLACE INTO core_events (seq, session_id, stream, event_type, data_json) VALUES (?, ?, ?, ?, ?)',
    ).run(
      9002,
      'ses_recover',
      'agent',
      'subagent.started',
      JSON.stringify({
        seq: 9002,
        at: 1,
        stream: 'agent',
        sessionId: 'ses_recover',
        adapterId: 'bare',
        turnId: 't_rec',
        event: { type: 'subagent.started', agentId: 'sub_rec', title: 'R' },
      }),
    );
    db.close();

    const rt2 = await createDirijen({ adapters: [adapterFull], stateDir: dir });
    const recovered = await rt2.sessions.get('ses_recover');
    assert.equal(recovered.state, 'unknown');
    // Closing runtime while a turn is active triggers turnRunner.abortAll map callback (turn.ts:586)
    const liveS = await rt2.sessions.create({ adapterId: 'full', cwd: dir });
    const inFlight = rt2.sessions.prompt(liveS.id, 'hang').catch(() => undefined);
    await new Promise((r) => setTimeout(r, 15));
    await rt2.close();
    await inFlight;

    // Direct sessions.agentEvents, background prompt async rejection (sessions.ts:493), and isPinned lifecycle.require catch (turn.ts:188)
    const dir2 = join(dir, 'direct-ses');
    const dCtx = createCtx();
    const dStore = createStore(dCtx, { dir: dir2 });
    await dStore.load();
    const dBus = createBus({ now: () => 1 });
    const dPolicy = createPolicy();
    const dRouter = createAttentionRouter({ ctx: dCtx, store: dStore, bus: dBus, policy: dPolicy });
    const dReg = (await import('../src/registry.ts')).createRegistry();
    dReg.register(adapterFull);
    let putCountToThrow = 0;
    const wrappedDStore = {
      ...dStore,
      putSession(s: Session) {
        if (putCountToThrow > 0) {
          putCountToThrow -= 1;
          if (putCountToThrow === 0) throw new Error('putSession boom in settle');
        }
        dStore.putSession(s);
      },
    };
    const dSess = createSessions({
      ctx: dCtx,
      store: wrappedDStore,
      bus: dBus,
      router: dRouter,
      registry: dReg,
      policy: dPolicy,
      strict: true,
      interactive: false,
      defaultOnNoAnswer: 'deny',
      maxOpenHandles: 1,
    });
    const dCreated = dSess.create({ adapterId: 'full', cwd: dir2 });
    assert.deepEqual(dSess.agentEvents(dCreated.id), []);
    await dSess.prepare(dCreated.id, { warmup: true });
    // Delete from store without closing handle, then open second session with maxOpenHandles=1 -> triggers isPinned lifecycle.require catch (turn.ts:188)
    dStore.deleteSession(dCreated.id);
    const dCreated2 = dSess.create({ adapterId: 'full', cwd: dir2 });
    await dSess.prepare(dCreated2.id, { warmup: true });
    // Throw on 2nd putSession (when turn settles asynchronously) -> triggers started.run().catch(...) (sessions.ts:493)
    putCountToThrow = 2;
    void dSess.prompt(dCreated2.id, 'bg-fail', { await: false });
    await new Promise((r) => setTimeout(r, 25));
    await dSess.dispose();
    await dStore.close();

    // Direct TurnRunner without router.onSettled leaves request.id in pendingAttention until line 246 filter runs
    const dir3 = join(dir, 'direct-turn');
    const tCtx = createCtx();
    const tStore = createStore(tCtx, { dir: dir3 });
    await tStore.load();
    const tBus = createBus({ now: () => 1 });
    const tPolicy = createPolicy();
    const tRouter = createAttentionRouter({ ctx: tCtx, store: tStore, bus: tBus, policy: tPolicy });
    const { createLifecycle } = await import('../src/sessions/session/lifecycle.ts');
    const { createEventReducer } = await import('../src/sessions/session/reducer.ts');
    const { createModelCatalog } = await import('../src/sessions/session/models.ts');
    const { createTurnRunner } = await import('../src/sessions/session/turn.ts');
    const { createRegistry } = await import('../src/registry.ts');
    const tReg = createRegistry();
    const tAdapter = makeAdapter('tr', {
      async *run(o) {
        const res = await o.attention?.onRequest?.({ kind: 'permission', title: 'Direct', canDefer: false });
        yield { type: 'text.delta', text: res?.type ?? '' };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
    });
    tReg.register(tAdapter);
    const tLife = createLifecycle({ ctx: tCtx, store: tStore, bus: tBus, strict: true });
    const tModels = createModelCatalog({ ctx: tCtx, registry: tReg });
    const tReduce = createEventReducer({ bus: tBus, lifecycle: tLife, models: tModels });
    const tRunner = createTurnRunner({
      ctx: tCtx,
      bus: tBus,
      router: tRouter,
      lifecycle: tLife,
      reduce: tReduce,
      interactive: true,
    });
    const tSes = makeSession('ses_direct_turn', { adapterId: 'tr', cwd: dir3 });
    tStore.putSession(tSes);
    const started = tRunner.start(tSes, tAdapter, 'ask', { interactive: true });
    const done = started.run();
    await new Promise((r) => setTimeout(r, 15));
    const req = tRouter.pending(tSes.id)[0]!;
    tRouter.answer(tSes.id, req.id, req.generation, { type: 'approved' });
    await done;
    await tRunner.closeAll();
    await tStore.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
