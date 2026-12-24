/**
 * ServerHookPipeline ordering invariants, quantified: handlers registered in
 * arbitrary order with arbitrary priorities execute highest-priority-first
 * (registration order breaking ties), a handler that returns without calling
 * `next()` short-circuits the rest of the chain, and `handlers()` reports
 * that execution order. The pipeline is constructible standalone, so no host
 * context is needed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createServerHookPipeline } from '../src/server/hooks.ts';
import { fcParams } from './setup-fc.ts';

interface TrailPayload {
  trail: string[];
  stoppedBy?: string;
}

interface HandlerSpec {
  priority: number;
  behavior: 'pass' | 'stop';
}

const handlerSpecArb: fc.Arbitrary<HandlerSpec> = fc.record({
  priority: fc.integer({ min: -2, max: 2 }),
  behavior: fc.constantFrom<HandlerSpec['behavior']>('pass', 'stop'),
});

test('property: execution is priority-ordered and a stop short-circuits the chain', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(handlerSpecArb, { maxLength: 8 }), async (specs) => {
      const pipeline = createServerHookPipeline();
      const name = 'session.beforeCreate' as const;

      specs.forEach((spec, index) => {
        const id = `h-${index}`;
        if (spec.behavior === 'pass') {
          pipeline.use<TrailPayload>(
            name,
            async (payload, next) => next({ ...payload, trail: [...payload.trail, id] }),
            { id, priority: spec.priority },
          );
        } else {
          pipeline.use<TrailPayload>(
            name,
            async (payload) => ({ ...payload, trail: [...payload.trail, id], stoppedBy: id }),
            {
              id,
              priority: spec.priority,
            },
          );
        }
      });

      const sorted = specs
        .map((spec, index) => ({ ...spec, id: `h-${index}`, index }))
        .sort((a, b) => b.priority - a.priority || a.index - b.index);
      assert.deepEqual(
        pipeline.handlers(name),
        sorted.map((entry) => entry.id),
        'handlers() reports execution order',
      );
      assert.equal(pipeline.size(), specs.length);

      const stopAt = sorted.findIndex((entry) => entry.behavior === 'stop');
      const executed = stopAt === -1 ? sorted : sorted.slice(0, stopAt + 1);
      const result = await pipeline.run<TrailPayload>(name, { trail: [] });
      assert.deepEqual(
        result.trail,
        executed.map((entry) => entry.id),
        'only the prefix up to the stop ran',
      );
      assert.equal(result.stoppedBy, stopAt === -1 ? undefined : sorted[stopAt]?.id);
    }),
    fcParams,
  );
});

test('a hook calling next() twice runs downstream handlers once and reuses the first result', async () => {
  const pipeline = createServerHookPipeline();
  let downstreamCalls = 0;
  pipeline.use<TrailPayload>(
    'session.beforeCreate',
    async (payload, next) => {
      const first = await next({ ...payload, trail: [...payload.trail, 'outer-first'] });
      const second = await next({ ...payload, trail: [...payload.trail, 'outer-second'] });
      assert.equal(second, first, 'later next() calls reuse the first forwarded result');
      return second;
    },
    { id: 'outer', priority: 10 },
  );
  pipeline.use<TrailPayload>(
    'session.beforeCreate',
    async (payload) => {
      downstreamCalls += 1;
      return { ...payload, trail: [...payload.trail, 'inner'] };
    },
    { id: 'inner', priority: 0 },
  );

  const result = await pipeline.run<TrailPayload>('session.beforeCreate', { trail: [] });
  assert.equal(downstreamCalls, 1, 'downstream handler runs exactly once');
  assert.deepEqual(result.trail, ['outer-first', 'inner']);
});
