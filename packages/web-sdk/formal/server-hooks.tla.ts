/**
 * DIRECT — exercises `packages/web-sdk/src/server/hooks.ts`
 * (`createServerHookPipeline`: priority/seq ordering, transform, short-circuit,
 * bare-`next()` forwarding, sync throw rejection, unsubscribe/size/names and
 * empty-run promise reuse; `executeHookedOperation`: before veto/transform,
 * after merge, no-hook path).
 *
 * State: `lastCase` selects one of 13 hook scenarios; `caseHolds` records the
 * async-evaluated result. Each scenario builds a fresh pipeline.
 * Bounds: fixed literal hook names/payloads; at most four handlers.
 * Properties: higher priority runs first and ties break on registration order;
 * explicit return overrides downstream, bare `next()` forwards it, returning
 * nothing without `next()` passes the current payload; handlers after a
 * short-circuit never run; sync throws reject; unsubscribe is
 * idempotent and updates size/names/has; double `next()` is single-flight and
 * reruns downstream once; before cancel throws the custom error and skips the
 * operation; before/after transforms merge; no-hook operation runs directly;
 * empty-area runs reuse the promise for the same payload object.
 * Exclusions: React/host integration, real plugin registration, cross-instance
 * caches, concurrent hook mutation during a run.
 */
import {
  createServerHookPipeline,
  executeHookedOperation,
  type HookPayloadFor,
} from '../src/server/hooks.ts';

type CaseId =
  | 'order_shortcircuit'
  | 'forward_transform'
  | 'bare_next_forward'
  | 'return_wins'
  | 'double_next_single_flight'
  | 'sync_throw_rejects'
  | 'unsubscribe_idempotent'
  | 'has_names_size'
  | 'execute_cancel'
  | 'execute_transform'
  | 'execute_no_hooks'
  | 'empty_promise_reuse'
  | 'empty_payload_identity';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const rejectsWith = async (fn: () => Promise<unknown>, message: string): Promise<boolean> => {
  try {
    await fn();
    return false;
  } catch (error) {
    return error instanceof Error && error.message === message;
  }
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'order_shortcircuit') {
    const log: string[] = [];
    const p = createServerHookPipeline();
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, _next) => {
        log.push('low');
        return { ...payload, low: true };
      },
      { id: 'low', priority: 0 },
    );
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, next) => {
        log.push('tie1');
        return await next({ ...payload, tie1: true });
      },
      { id: 'tie1', priority: 5 },
    );
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, _next) => {
        log.push('tie2');
        return { ...payload, tie2: true };
      },
      { id: 'tie2', priority: 5 },
    );
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, next) => {
        log.push('high');
        return await next({ ...payload, high: true });
      },
      { id: 'high', priority: 10 },
    );
    const result = await p.run<Record<string, unknown>>('session.beforeCreate', {});
    return (
      log.join(',') === 'high,tie1,tie2' &&
      result['high'] === true &&
      result['tie1'] === true &&
      result['tie2'] === true &&
      result['low'] === undefined
    );
  }
  if (id === 'forward_transform') {
    const p = createServerHookPipeline();
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, next) => {
        const downstream = await next({ ...payload, high: true });
        return downstream;
      },
      { id: 'high', priority: 10 },
    );
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, next) => {
        return await next({ ...payload, tie: true });
      },
      { id: 'tie', priority: 5 },
    );
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload) => {
        return { ...payload, low: true };
      },
      { id: 'low', priority: 0 },
    );
    const result = await p.run<Record<string, unknown>>('session.beforeCreate', {});
    return result['high'] === true && result['tie'] === true && result['low'] === true;
  }
  if (id === 'bare_next_forward') {
    const p = createServerHookPipeline();
    p.use<Record<string, unknown>>('session.beforeCreate', async (_payload, next) => {
      return await next();
    });
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async () => undefined as unknown as Record<string, unknown>,
    );
    p.use<Record<string, unknown>>('session.beforeCreate', async (payload) => ({
      ...payload,
      tail: true,
    }));
    const result = await p.run<Record<string, unknown>>('session.beforeCreate', { seed: 1 });
    const q = createServerHookPipeline();
    q.use<Record<string, unknown>>('session.beforeCreate', async (_payload, next) => {
      return await next();
    });
    q.use<Record<string, unknown>>('session.beforeCreate', async (_payload, next) => {
      return await next();
    });
    q.use<Record<string, unknown>>('session.beforeCreate', async (payload) => ({
      ...payload,
      tail: true,
    }));
    const forwarded = await q.run<Record<string, unknown>>('session.beforeCreate', { seed: 2 });
    return (
      result['seed'] === 1 &&
      result['tail'] === undefined &&
      forwarded['seed'] === 2 &&
      forwarded['tail'] === true
    );
  }
  if (id === 'return_wins') {
    const log: string[] = [];
    const p = createServerHookPipeline();
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, next) => {
        log.push('outer');
        await next({ ...payload, inner: true });
        return { winner: 'outer' };
      },
      { id: 'outer', priority: 10 },
    );
    p.use<Record<string, unknown>>('session.beforeCreate', async (payload) => {
      log.push('inner');
      return { ...payload, inner: true };
    });
    const result = await p.run<Record<string, unknown>>('session.beforeCreate', {});
    return log.join(',') === 'outer,inner' && result['winner'] === 'outer' && result['inner'] === undefined;
  }
  if (id === 'double_next_single_flight') {
    const log: string[] = [];
    const p = createServerHookPipeline();
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload, next) => {
        log.push('outer');
        const first = await next({ ...payload, first: true });
        const second = await next({ ...payload, second: true });
        log.push(first === second ? 'same' : 'different');
        return second;
      },
      { id: 'outer', priority: 10 },
    );
    p.use<Record<string, unknown>>(
      'session.beforeCreate',
      async (payload) => {
        log.push('inner');
        return { ...payload, inner: true };
      },
      { id: 'inner', priority: 0 },
    );
    const result = await p.run<Record<string, unknown>>('session.beforeCreate', { seed: 1 });
    return (
      log.join(',') === 'outer,inner,same' &&
      result['first'] === true &&
      result['second'] === undefined &&
      result['inner'] === true &&
      result['seed'] === 1
    );
  }
  if (id === 'sync_throw_rejects') {
    const p = createServerHookPipeline();
    p.use<Record<string, unknown>>('session.beforeCreate', (() => {
      throw new Error('sync boom');
    }) as never);
    return rejectsWith(() => p.run('session.beforeCreate', {}), 'sync boom');
  }
  if (id === 'unsubscribe_idempotent') {
    const p = createServerHookPipeline();
    const disposeA = p.use<Record<string, unknown>>('session.beforeCreate', async (payload) => payload, {
      id: 'a',
    });
    p.use<Record<string, unknown>>('session.beforeCreate', async (payload) => payload, { id: 'b' });
    const before = p.size();
    disposeA();
    const afterFirst = p.size();
    disposeA();
    return (
      before === 2 &&
      afterFirst === 1 &&
      p.size() === 1 &&
      p.handlers('session.beforeCreate').join(',') === 'b' &&
      p.has?.('session.beforeCreate') === true &&
      p.names().join(',') === 'session.beforeCreate'
    );
  }
  if (id === 'has_names_size') {
    const p = createServerHookPipeline();
    const emptyRun = await p.run('session.beforeCreate', { x: 1 });
    const hadBefore = p.has?.('session.beforeCreate') === true;
    const dispose = p.use<Record<string, unknown>>('session.afterCreate', async (payload) => payload);
    const during = p.has?.('session.afterCreate') === true && p.size() === 1 && p.names().length === 1;
    dispose();
    const after = p.has?.('session.afterCreate') !== true && p.size() === 0 && p.names().length === 0;
    return hadBefore === false && during && after && emptyRun['x'] === 1;
  }
  if (id === 'execute_cancel') {
    const p = createServerHookPipeline();
    let ran = false;
    p.use<HookPayloadFor<'session.beforeCreate'>>('session.beforeCreate', async () => ({
      body: {},
      cancel: true,
      reason: 'veto',
    }));
    return rejectsWith(
      () =>
        executeHookedOperation({
          hooks: p,
          beforeHook: 'session.beforeCreate',
          afterHook: 'session.afterCreate',
          input: { body: { x: 1 } },
          cancelError: (reason) => new Error(`custom:${reason}`),
          run: async () => {
            ran = true;
            return { result: null, afterPayload: { session: { id: 's1' } } };
          },
        }),
      'custom:veto',
    ).then((ok) => ok && !ran);
  }
  if (id === 'execute_transform') {
    const p = createServerHookPipeline();
    p.use<HookPayloadFor<'session.beforeCreate'>>('session.beforeCreate', async (input) => ({
      ...input,
      extra: true,
    }));
    p.use<HookPayloadFor<'session.afterCreate'>>('session.afterCreate', async (input) => ({
      ...input,
      hooked: true,
    }));
    let sawExtra = false;
    const result = (await executeHookedOperation({
      hooks: p,
      beforeHook: 'session.beforeCreate',
      afterHook: 'session.afterCreate',
      input: { body: { x: 1 } },
      run: async (resolved) => {
        sawExtra = (resolved as unknown as Record<string, unknown>)['extra'] === true;
        return { result: null, afterPayload: { session: { id: 's1' } } };
      },
    })) as unknown as Record<string, unknown>;
    return sawExtra && result['hooked'] === true && (result['session'] as { id: string }).id === 's1';
  }
  if (id === 'execute_no_hooks') {
    let sawInput = false;
    const result = await executeHookedOperation({
      beforeHook: 'session.beforeCreate',
      afterHook: 'session.afterCreate',
      input: { body: { x: 1 } },
      run: async (resolved) => {
        sawInput = resolved['body'] !== undefined;
        return { result: null, afterPayload: { session: { id: 's2' } } };
      },
    });
    return sawInput && (result['session'] as { id: string }).id === 's2';
  }
  if (id === 'empty_promise_reuse') {
    const p = createServerHookPipeline();
    const payload = { x: 1 };
    const first = p.run('session.beforeCreate', payload);
    const second = p.run('session.beforeCreate', payload);
    const different = p.run('session.beforeCreate', { x: 2 });
    return first === second && first !== different && (await first) === payload;
  }
  const p = createServerHookPipeline();
  const payload = { x: 1 };
  const result = await p.run('session.beforeCreate', payload);
  return result === payload;
};

export const checkServerHookCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const serverHookCasesHold = () => lastCase === 'none' || caseHolds;
