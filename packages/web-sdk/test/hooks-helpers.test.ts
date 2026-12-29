import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createHookVetoError,
  createServerHookPipeline,
  executeHookedOperation,
  HOOK_SPECS,
  type HookPayloadFor,
  type HookSpec,
  HookVetoError,
  isHookVeto,
  runAfter,
  runBefore,
  runNotify,
} from '../src/server/index.ts';

test('HOOK_SPECS is the declarative single source for names, payloads, timing, veto and mutability', () => {
  const names = Object.keys(HOOK_SPECS);
  assert.equal(names.length, 116);
  for (const required of [
    'session.beforeCreate',
    'session.afterCreate',
    'session.beforePrompt',
    'session.afterPrompt',
    'recall.beforeInject',
    'recall.afterInject',
    'messages.beforeRespond',
    'events.onPublish',
    'attention.onRequest',
    'plugin.beforeInstall',
    'adapter.beforeProbe',
    'coord.beforeCatalogRemove',
    'coord.beforeDispatch',
    'coord.beforeWake',
    'coord.beforeSettle',
    'agent.beforeLaunch',
    'agent.beforePrompt',
  ]) {
    assert.ok(required in HOOK_SPECS, `expected built-in hook '${required}'`);
  }
  for (const [name, spec] of Object.entries(HOOK_SPECS)) {
    const metadata = spec as HookSpec;
    assert.ok(['before', 'after', 'notify'].includes(metadata.kind), `${name} kind`);
    assert.equal(typeof metadata.veto, 'boolean', `${name} veto metadata`);
  }

  assert.equal(HOOK_SPECS['session.beforePrompt'].kind, 'before');
  assert.equal(HOOK_SPECS['session.beforePrompt'].veto, true);
  assert.deepEqual(HOOK_SPECS['session.beforePrompt'].mutable, ['text']);
  assert.equal(HOOK_SPECS['session.afterPrompt'].kind, 'after');
  assert.equal(HOOK_SPECS['session.afterPrompt'].veto, false);
  assert.equal(HOOK_SPECS['attention.onRequest'].kind, 'notify');
  assert.equal(HOOK_SPECS['attention.onRequest'].veto, false);
  assert.equal(HOOK_SPECS['events.onPublish'].kind, 'before');
  assert.equal(HOOK_SPECS['events.onPublish'].veto, true);

  const recall = HOOK_SPECS['recall.beforeInject'];
  assert.equal(recall.kind, 'before');
  assert.equal(recall.veto, true);
  for (const key of ['text', 'references', 'recall', 'opts']) {
    assert.ok(recall.mutable?.includes(key), `recall.beforeInject mutable includes '${key}'`);
  }

  const messages = HOOK_SPECS['messages.beforeRespond'];
  assert.equal(messages.kind, 'before');
  assert.equal(messages.phase, 'after');
  assert.equal(messages.veto, true);
  assert.deepEqual(messages.mutable, ['messages']);
});

test('shared veto guard and error factory expose one contract', () => {
  assert.equal(isHookVeto({ cancel: true }), true);
  assert.equal(isHookVeto({ cancel: true, reason: 'no' }), true);
  assert.equal(isHookVeto({ cancel: false }), false);
  assert.equal(isHookVeto({ reason: 'no' }), false);
  assert.equal(isHookVeto(null), false);
  assert.equal(isHookVeto('cancel'), false);

  const defaultError = createHookVetoError();
  assert.ok(defaultError instanceof HookVetoError);
  assert.equal(defaultError.code, 'HOOK_VETO');
  assert.equal(defaultError.reason, 'operation cancelled by plugin hook');
  const customError = new HookVetoError('blocked');
  assert.equal(customError.message, 'blocked');
  assert.equal(customError.reason, 'blocked');
});

test('runBefore: no-handler identity, transform merge/mutability, veto reasons and errors', async () => {
  const payload = { sessionId: 's1', text: 'hello' };
  const empty = createServerHookPipeline();
  assert.equal(await runBefore(empty, 'session.beforePrompt', payload), payload);
  assert.equal(await runBefore(undefined, 'session.beforePrompt', payload), payload);

  const hooks = createServerHookPipeline();
  hooks.use<HookPayloadFor<'session.beforePrompt'>>('session.beforePrompt', async (p) => ({
    ...p,
    text: `${p.text}!`,
    sessionId: 'rewritten',
    extra: 'ignored',
  }));
  const transformed = await runBefore(hooks, 'session.beforePrompt', payload);
  assert.notEqual(transformed, payload);
  assert.equal(transformed.text, 'hello!');
  assert.equal(transformed.sessionId, 's1', 'non-mutable keys are preserved');
  assert.equal(transformed['extra'], undefined, 'undeclared mutable keys are dropped');

  const vetoing = createServerHookPipeline();
  vetoing.use<HookPayloadFor<'session.beforePrompt'>>('session.beforePrompt', async (p) => ({
    ...p,
    cancel: true,
    reason: 'blocked by policy',
  }));
  await assert.rejects(
    () => runBefore(vetoing, 'session.beforePrompt', payload),
    (error: unknown) =>
      error instanceof HookVetoError && error.reason === 'blocked by policy' && error.code === 'HOOK_VETO',
  );
  await assert.rejects(
    () =>
      runBefore(vetoing, 'session.beforePrompt', payload, {
        defaultCancelReason: 'fallback',
        cancelError: (reason) => new Error(`mapped:${reason}`),
      }),
    /mapped:blocked by policy/,
  );

  const reasonless = createServerHookPipeline();
  reasonless.use<HookPayloadFor<'session.beforePrompt'>>('session.beforePrompt', async (p) => ({
    ...p,
    cancel: true,
  }));
  await assert.rejects(
    () => runBefore(reasonless, 'session.beforePrompt', payload, { defaultCancelReason: 'fallback' }),
    (error: unknown) => error instanceof HookVetoError && error.reason === 'fallback',
  );

  const throwing = createServerHookPipeline();
  throwing.use<HookPayloadFor<'session.beforePrompt'>>('session.beforePrompt', async () => {
    throw new Error('handler exploded');
  });
  await assert.rejects(() => runBefore(throwing, 'session.beforePrompt', payload), /handler exploded/);
});

test('runAfter: transform merge, no veto, error propagation and no-handler identity', async () => {
  const payload = { sessionId: 's1' };
  const hooks = createServerHookPipeline();
  hooks.use<HookPayloadFor<'session.afterDelete'>>('session.afterDelete', async (p) => ({
    ...p,
    sessionId: 's2',
    cancel: true,
    reason: 'ignored',
  }));
  const transformed = await runAfter(hooks, 'session.afterDelete', payload);
  assert.equal(transformed.sessionId, 's2');
  assert.equal(transformed['cancel'], undefined);
  assert.equal(transformed['reason'], undefined);
  assert.equal(transformed.sessionId, 's2');

  assert.equal(await runAfter(undefined, 'session.afterDelete', payload), payload);
  const empty = createServerHookPipeline();
  assert.equal(await runAfter(empty, 'session.afterDelete', payload), payload);

  const throwing = createServerHookPipeline();
  throwing.use<HookPayloadFor<'session.afterDelete'>>('session.afterDelete', async () => {
    throw new Error('after exploded');
  });
  await assert.rejects(() => runAfter(throwing, 'session.afterDelete', payload), /after exploded/);

  const messages = createServerHookPipeline();
  messages.use<HookPayloadFor<'messages.beforeRespond'>>('messages.beforeRespond', async (p) => ({
    ...p,
    messages: [],
  }));
  const result = await runAfter(messages, 'messages.beforeRespond', {
    sessionId: 's1',
    messages: [{ id: 'm1' } as never],
  });
  assert.deepEqual(result.messages, []);
});

test('runNotify observes without rewriting and propagates errors', async () => {
  const hooks = createServerHookPipeline();
  let calls = 0;
  hooks.use<HookPayloadFor<'attention.onRequest'>>('attention.onRequest', async (p) => {
    calls += 1;
    return { ...p, sessionId: 'rewritten' };
  });
  const payload = { sessionId: 's1', request: { id: 'r1' } };
  const result = await runNotify(hooks, 'attention.onRequest', payload);
  assert.equal(calls, 1);
  assert.equal(result, payload);
  assert.equal(result.sessionId, 's1');

  const empty = createServerHookPipeline();
  assert.equal(await runNotify(empty, 'attention.onRequest', payload), payload);
  assert.equal(await runNotify(undefined, 'attention.onRequest', payload), payload);

  const throwing = createServerHookPipeline();
  throwing.use<HookPayloadFor<'attention.onRequest'>>('attention.onRequest', async () => {
    throw new Error('notify exploded');
  });
  await assert.rejects(() => runNotify(throwing, 'attention.onRequest', payload), /notify exploded/);
});

test('plugin-owned dynamic hooks remain open-ended under plugin.* with unknown payloads', async () => {
  const hooks = createServerHookPipeline();
  const seen: unknown[] = [];
  const dispose = hooks.use<{ count: number }>('plugin.demo.audit', async (payload) => {
    seen.push(payload);
    return { count: payload.count + 1 };
  });

  const payload = { count: 1 };
  const viaRun = await hooks.run('plugin.demo.audit', payload);
  assert.deepEqual(viaRun, { count: 2 });
  const viaSpec = await hooks.runSpec?.('plugin.demo.audit', payload);
  assert.deepEqual(viaSpec, { count: 2 });
  const viaBefore = await runBefore(hooks, 'plugin.demo.audit', payload);
  assert.deepEqual(viaBefore, { count: 2 });
  const viaAfter = await runAfter(hooks, 'plugin.demo.audit', payload);
  assert.deepEqual(viaAfter, { count: 2 });
  const viaNotify = await runNotify(hooks, 'plugin.demo.audit', payload);
  assert.equal(viaNotify, payload);
  assert.equal(seen.length, 5);
  assert.equal(hooks.has?.('plugin.demo.audit'), true);

  dispose();
  dispose();
  assert.equal(hooks.has?.('plugin.demo.audit'), false);
  assert.equal(hooks.size(), 0);
  assert.deepEqual(await runNotify(hooks, 'plugin.demo.audit', payload), payload);

  hooks.use<unknown>('plugin.demo.echo', async (value) => value);
  assert.equal(await hooks.run('plugin.demo.echo', 'opaque'), 'opaque');
  const vetoing = createServerHookPipeline();
  vetoing.use<{ value: string }>('plugin.demo.veto', async (value) => ({
    ...value,
    cancel: true,
    reason: 'plugin veto',
  }));
  await assert.rejects(
    () => runBefore(vetoing, 'plugin.demo.veto', { value: 'x' }),
    (error: unknown) => error instanceof HookVetoError && error.reason === 'plugin veto',
  );
});

test('executeHookedOperation consumes specs and preserves TResult separately from afterPayload', async () => {
  const hooks = createServerHookPipeline();
  hooks.use<HookPayloadFor<'adapter.beforeProbe'>>('adapter.beforeProbe', async (p) => ({
    ...p,
    adapterId: `${p.adapterId}-resolved`,
  }));
  hooks.use<HookPayloadFor<'adapter.afterProbe'>>('adapter.afterProbe', async (p) => ({
    ...p,
    adapter: { id: 'hooked' },
  }));

  const operationResult = { token: 'result-value' };
  let sawResolved = '';
  const returned = await executeHookedOperation({
    hooks,
    beforeHook: 'adapter.beforeProbe',
    afterHook: 'adapter.afterProbe',
    input: { adapterId: 'a1' },
    run: async (resolved) => {
      sawResolved = resolved.adapterId;
      return {
        result: operationResult,
        afterPayload: { adapter: { id: 'raw' }, restartRequired: false as const },
      };
    },
  });
  assert.equal(sawResolved, 'a1-resolved');
  assert.equal(returned.result, operationResult, 'operation result reference is preserved');
  assert.deepEqual(returned.afterPayload.adapter, { id: 'hooked' });
  assert.deepEqual(returned.adapter, { id: 'hooked' }, 'after fields remain at the top level');
  assert.equal(returned.afterPayload.restartRequired, false);

  const afterThrows = createServerHookPipeline();
  afterThrows.use<HookPayloadFor<'adapter.afterProbe'>>('adapter.afterProbe', async () => {
    throw new Error('after hook failed');
  });
  let ran = false;
  await assert.rejects(
    () =>
      executeHookedOperation({
        hooks: afterThrows,
        beforeHook: 'adapter.beforeProbe',
        afterHook: 'adapter.afterProbe',
        input: { adapterId: 'a1' },
        run: async () => {
          ran = true;
          return {
            result: { ok: true },
            afterPayload: { adapter: null, restartRequired: false as const },
          };
        },
      }),
    /after hook failed/,
  );
  assert.equal(ran, true, 'after-hook errors surface after the operation ran');

  const veto = createServerHookPipeline();
  veto.use<HookPayloadFor<'adapter.beforeProbe'>>('adapter.beforeProbe', async (p) => ({
    ...p,
    cancel: true,
    reason: 'no probe',
  }));
  let vetoRan = false;
  await assert.rejects(
    () =>
      executeHookedOperation({
        hooks: veto,
        beforeHook: 'adapter.beforeProbe',
        afterHook: 'adapter.afterProbe',
        input: { adapterId: 'a1' },
        cancelError: (reason) => new Error(`denied:${reason}`),
        run: async () => {
          vetoRan = true;
          return {
            result: null,
            afterPayload: { adapter: null, restartRequired: false as const },
          };
        },
      }),
    /denied:no probe/,
  );
  assert.equal(vetoRan, false);
});

test('priority ordering and idempotent unsubscribe are unchanged through typed helpers', async () => {
  const hooks = createServerHookPipeline();
  const trace: string[] = [];
  const offLow = hooks.use<HookPayloadFor<'session.beforePrompt'>>(
    'session.beforePrompt',
    async (p, next) => {
      trace.push('low');
      return next({ ...p, text: `${p.text}+low` });
    },
    { id: 'low', priority: 0 },
  );
  hooks.use<HookPayloadFor<'session.beforePrompt'>>(
    'session.beforePrompt',
    async (p, next) => {
      trace.push('high');
      return next({ ...p, text: `${p.text}+high` });
    },
    { id: 'high', priority: 10 },
  );
  const result = await runBefore(hooks, 'session.beforePrompt', { sessionId: 's1', text: 'seed' });
  assert.equal(result.text, 'seed+high+low');
  assert.deepEqual(trace, ['high', 'low']);
  assert.deepEqual(hooks.handlers('session.beforePrompt'), ['high', 'low']);
  offLow();
  offLow();
  assert.deepEqual(hooks.handlers('session.beforePrompt'), ['high']);
  assert.equal(hooks.size(), 1);
  assert.deepEqual(hooks.names(), ['session.beforePrompt']);
});
