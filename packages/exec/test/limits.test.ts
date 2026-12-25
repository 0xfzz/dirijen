/**
 * Spec-level control timeout and transport limits for exec sessions.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { defineExecAdapter, type ExecAdapterSpec } from '../src/index.ts';

const neverStream = (): ByteStream => ({
  async *[Symbol.asyncIterator]() {
    await new Promise(() => {});
  },
});

function makeCtx(spawned: Array<Record<string, unknown>>): AdapterCtx {
  const child: Child = {
    pid: 1,
    stdout: neverStream(),
    stderr: neverStream(),
    exited: new Promise(() => {}),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => 0,
  };
  return {
    ...createCtx({ quiet: true }),
    spawn: (_cmd: string, _args: string[], opts: Record<string, unknown>) => {
      spawned.push(opts);
      return child;
    },
    lines: async function* () {},
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  };
}

test('defineExecAdapter forwards spec controlTimeoutMs and transport killGraceMs', async () => {
  const spawned: Array<Record<string, unknown>> = [];
  const spec: ExecAdapterSpec = {
    id: 'exec-limits',
    name: 'Exec Limits',
    probe: { binary: 'node' },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false, onNoAnswer: 'deny' },
    launch: { argv: ['node', 'fake.js'] },
    rules: [],
    controlTimeoutMs: 10,
    limits: { transport: { killGraceMs: 4321 } },
    session: {
      turnFrame: (prompt) => ({ type: 'turn', prompt }),
      setModelFrame: (requestId, model) => ({ type: 'set_model', requestId, model }),
      response: () => null,
    },
  };
  const adapter = defineExecAdapter(spec, { ctx: makeCtx(spawned) });
  assert.ok(adapter.openSession);
  const session = await adapter.openSession({ sessionId: 's1', cwd: '/work' });
  try {
    assert.equal(spawned[0]?.['killGraceMs'], 4321);
    const started = Date.now();
    await assert.rejects(() => session.setModel?.('next') ?? Promise.resolve(), /did not answer .* in time/);
    assert.ok(Date.now() - started < 1_000, 'control timeout override applied instead of 10s default');
  } finally {
    await session.close();
  }
});
