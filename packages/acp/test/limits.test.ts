/**
 * Spec-level ACP timeout and transport limit plumbing.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { type AcpAdapterSpec, defineAcpAdapter } from '../src/index.ts';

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
    lines: async function* () {
      await new Promise(() => {});
    },
    which: async () => 'node',
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    clock: { now: () => 0 },
  };
}

test('defineAcpAdapter forwards spec setup timeout and transport limits', async () => {
  const spawned: Array<Record<string, unknown>> = [];
  const spec: AcpAdapterSpec = {
    id: 'acp-limits',
    name: 'ACP Limits',
    argv: ['node', 'fake-acp.js'],
    probe: { binary: 'node' },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false, onNoAnswer: 'deny' },
    timeouts: {
      setupMs: 15,
      controlMs: 12,
      cancelGraceMs: 123,
      taskPollMs: 50,
      compactTextMaxChars: 8,
      holds: { subagentMs: 100, backgroundTaskMs: 200, tailQuietMs: 5, backgroundTailQuietMs: 10 },
    },
    limits: { transport: { killGraceMs: 4321, lineCleanupTimeoutMs: 20 } },
  };
  const adapter = defineAcpAdapter(spec, { ctx: makeCtx(spawned) });
  assert.ok(adapter.openSession);
  const started = Date.now();
  await assert.rejects(
    () => adapter.openSession!({ sessionId: 's1', cwd: '/work' }),
    /did not answer in time/,
  );
  assert.ok(Date.now() - started < 1_000, 'setup timeout override applied instead of 30s default');
  assert.equal(spawned[0]?.['killGraceMs'], 4321);
});
