/** Default version probes must use the shared child-cancellation deadline. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, ByteStream, Child, SpawnOpts } from '@dirijen/protocol/adapter';
import { probeWith } from '../src/common/probe.ts';
import { DEFAULT_PROBE_LIMITS } from '../src/spec.ts';

function textStream(text: string): ByteStream {
  return {
    async *[Symbol.asyncIterator]() {
      if (text !== '') yield text;
    },
  };
}

function fakeChild(): Child {
  return {
    pid: 1,
    stdout: textStream('synthetic-v1.2.3\n'),
    stderr: textStream(''),
    exited: Promise.resolve(0),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => 0,
  };
}

test('the default version probe forwards a bounded cancellation signal', async () => {
  const spawned: SpawnOpts[] = [];
  const base = createCtx({ quiet: true });
  const ctx: AdapterCtx = {
    ...base,
    which: async () => '/workspace/synthetic-cli',
    spawn: (_command, _args, opts) => {
      spawned.push(opts);
      return fakeChild();
    },
  };
  const result = await probeWith(
    ctx,
    { binary: 'synthetic-cli', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
    { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  )({});
  assert.equal(result.installed, true);
  assert.equal(DEFAULT_PROBE_LIMITS.versionTimeoutMs, 5_000);
  if (!result.installed) throw new Error('synthetic binary unexpectedly missing');
  assert.equal(result.version, '1.2.3');
  assert.equal(spawned.length, 1);
  assert.ok(spawned[0]?.signal instanceof AbortSignal);
  assert.equal(spawned[0]?.signal?.aborted, false);
});

test('an explicit zero version timeout preserves the opt-out', async () => {
  const spawned: SpawnOpts[] = [];
  const base = createCtx({ quiet: true });
  const ctx: AdapterCtx = {
    ...base,
    which: async () => '/workspace/synthetic-cli',
    spawn: (_command, _args, opts) => {
      spawned.push(opts);
      return fakeChild();
    },
  };
  await probeWith(
    ctx,
    { binary: 'synthetic-cli', version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ } },
    { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    { probe: { versionTimeoutMs: 0 } },
  )({});
  assert.equal(spawned[0]?.signal, undefined);
});
