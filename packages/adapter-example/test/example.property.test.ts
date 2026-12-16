/**
 * Property-based invariants for the third-party example adapter.
 *
 * The example is the documented minimal T2 adapter: deterministic, no spawn,
 * no I/O. Its `run()` is a pure function of (binary, argv, RunOptions), so the
 * claims worth quantifying are over arbitrary prompts/options, not examples:
 *
 * - `run()` always yields exactly the four-event turn shape, in order, with
 *   the usage/completion constants fixed.
 * - `session.started` echoes `cwd` and uses `resume` when given, else the
 *   documented default session id.
 * - The text delta is `[binary argv...] prompt` — binary and argv are echoed
 *   verbatim (or the default binary when none is configured).
 * - `createAdapter({ binary, extraArgs, env })` maps the neutral host launch
 *   settings onto the same behavior, and launch env never changes the events.
 * - Identity metadata is constant regardless of options.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, RunOptions } from '@dirijen/protocol/adapter';
import * as fc from 'fast-check';
import { CONTRACT_VERSION, createAdapter, createExampleAdapter, exampleAdapter } from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

const binaryArb = fc.string({ minLength: 1, maxLength: 12 });
const argvArb = fc.array(fc.string({ maxLength: 8 }), { maxLength: 4 });
const promptArb = fc.string({ maxLength: 40 });
const cwdArb = fc.constantFrom('/workspace', '/tmp/project', '/home/user/work');

function runOpts(overrides: Partial<RunOptions> = {}): RunOptions {
  return {
    sessionId: 's_example',
    cwd: '/workspace',
    prompt: 'hello',
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
    ...overrides,
  };
}

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const ev of events) out.push(ev);
  return out;
}

const expectedText = (binary: string, argv: readonly string[], prompt: string): string =>
  `[${binary}${argv.length > 0 ? ` ${argv.join(' ')}` : ''}] ${prompt}`;

test('property: run yields the fixed four-event turn shape for arbitrary options and prompts', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        binary: fc.option(binaryArb, { nil: undefined }),
        argv: fc.option(argvArb, { nil: undefined }),
        prompt: promptArb,
        cwd: cwdArb,
        resume: fc.option(fc.string({ minLength: 1, maxLength: 16 }), { nil: undefined }),
      }),
      async ({ binary, argv, prompt, cwd, resume }) => {
        const adapter = createExampleAdapter({
          ...(binary === undefined ? {} : { binary }),
          ...(argv === undefined ? {} : { argv }),
        });
        const events = await collect(
          adapter.run(runOpts({ prompt, cwd, ...(resume === undefined ? {} : { resume }) })),
        );
        assert.deepEqual(
          events.map((e) => e.type),
          ['session.started', 'text.delta', 'usage', 'turn.completed'],
        );
        const [started, delta, usage, completed] = events;
        assert.equal(started?.type, 'session.started');
        if (started?.type === 'session.started') {
          assert.equal(started.sessionId, resume ?? 'example-session');
          assert.equal(started.cwd, cwd);
        }
        assert.equal(delta?.type, 'text.delta');
        if (delta?.type === 'text.delta') {
          assert.equal(delta.text, expectedText(binary ?? 'example-agent', argv ?? [], prompt));
        }
        assert.deepEqual(usage, { type: 'usage', inputTokens: 3, outputTokens: 2 });
        assert.deepEqual(completed, { type: 'turn.completed', stopReason: 'end_turn' });
      },
    ),
    fcParams,
  );
});

test('property: probe reports the configured binary and fixed version/auth for arbitrary options', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        binary: fc.option(binaryArb, { nil: undefined }),
        argv: fc.option(argvArb, { nil: undefined }),
      }),
      async ({ binary, argv }) => {
        const adapter = createExampleAdapter({
          ...(binary === undefined ? {} : { binary }),
          ...(argv === undefined ? {} : { argv }),
        });
        const probe = await adapter.probe();
        assert.equal(probe.installed, true);
        assert.equal(probe.binary, binary ?? 'example-agent');
        assert.equal(probe.version, '0.0.1');
        assert.deepEqual(probe.auth, { state: 'unknown' });
      },
    ),
    fcParams,
  );
});

test('property: identity metadata and contract version are constant regardless of options', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        binary: fc.option(binaryArb, { nil: undefined }),
        argv: fc.option(argvArb, { nil: undefined }),
      }),
      (opts) => {
        for (const adapter of [
          createExampleAdapter(
            opts.binary === undefined && opts.argv === undefined
              ? {}
              : {
                  ...(opts.binary === undefined ? {} : { binary: opts.binary }),
                  ...(opts.argv === undefined ? {} : { argv: opts.argv }),
                },
          ),
          exampleAdapter,
        ]) {
          assert.equal(adapter.id, 'example');
          assert.equal(adapter.name, 'Example Harness (third-party)');
          assert.equal(adapter.tier, 'T2');
          assert.equal(adapter.contract, CONTRACT_VERSION);
          assert.equal(adapter.capabilities.streaming, true);
          assert.equal(adapter.capabilities.resume, true);
        }
      },
    ),
    fcParams,
  );
});

test('property: createAdapter maps binary/extraArgs onto the same echo, and env never changes events', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({
        binary: fc.option(binaryArb, { nil: undefined }),
        extraArgs: fc.option(argvArb, { nil: undefined }),
        env: fc.array(fc.tuple(fc.string({ minLength: 1, maxLength: 6 }), fc.string({ maxLength: 6 })), {
          maxLength: 3,
        }),
        prompt: promptArb,
        cwd: cwdArb,
      }),
      async ({ binary, extraArgs, env, prompt, cwd }) => {
        const launchEnv = Object.fromEntries(env);
        const adapter = createAdapter({
          ...(binary === undefined ? {} : { binary }),
          ...(extraArgs === undefined ? {} : { extraArgs }),
          env: launchEnv,
        });
        const withEnv = await collect(adapter.run(runOpts({ prompt, cwd, env: { HOST: '1' } })));
        const bare = createExampleAdapter({
          ...(binary === undefined ? {} : { binary }),
          ...(extraArgs === undefined ? {} : { argv: extraArgs }),
        });
        const withoutEnv = await collect(bare.run(runOpts({ prompt, cwd })));
        assert.deepEqual(withEnv, withoutEnv);
        const delta = withEnv[1];
        assert.equal(delta?.type, 'text.delta');
        if (delta?.type === 'text.delta') {
          assert.equal(delta.text, expectedText(binary ?? 'example-agent', extraArgs ?? [], prompt));
        }
      },
    ),
    fcParams,
  );
});

test('property: separate adapter instances do not share configuration', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.record({ first: binaryArb, second: binaryArb, prompt: promptArb }),
      async ({ first, second, prompt }) => {
        fc.pre(first !== second);
        const a = await collect(createExampleAdapter({ binary: first }).run(runOpts({ prompt })));
        const b = await collect(createExampleAdapter({ binary: second }).run(runOpts({ prompt })));
        const textA = a[1]?.type === 'text.delta' ? a[1].text : '';
        const textB = b[1]?.type === 'text.delta' ? b[1].text : '';
        assert.equal(textA, expectedText(first, [], prompt));
        assert.equal(textB, expectedText(second, [], prompt));
        assert.notEqual(textA, textB);
      },
    ),
    fcParams,
  );
});
