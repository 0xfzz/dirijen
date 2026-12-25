/**
 * Spec-level limits and platform-backed home resolution.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import {
  captureProcess,
  DEFAULT_PROBE_LIMITS,
  DEFAULT_SPEC_LIMITS,
  DEFAULT_TRANSPORT_LIMITS,
  loginWith,
  readLfLines,
  resolveHomeDir,
} from '../src/index.ts';

const noop = () => {};

function openStream(chunks: readonly string[] = []): ByteStream {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function makeChild(opts: { stdout?: readonly string[]; holdExit?: boolean; exitCode?: number } = {}): {
  child: Child;
  finish(code?: number): void;
} {
  let resolveExit: (code: number) => void = () => {};
  const exited = opts.holdExit
    ? new Promise<number>((resolve) => {
        resolveExit = resolve;
      })
    : Promise.resolve(opts.exitCode ?? 0);
  return {
    child: {
      pid: 1,
      stdout: openStream(opts.stdout),
      stderr: openStream(),
      exited,
      write: () => true,
      end: () => {},
      kill: () => {},
      stop: async () => {
        resolveExit(opts.exitCode ?? 0);
        return opts.exitCode ?? 0;
      },
    },
    finish: (code = opts.exitCode ?? 0) => resolveExit(code),
  };
}

function makeCtx(child: Child, spawned: Array<Record<string, unknown>>): AdapterCtx {
  const base = createCtx({ quiet: true });
  return {
    ...base,
    spawn: (_cmd: string, _args: string[], opts: Record<string, unknown>) => {
      spawned.push(opts);
      return child;
    },
    lines: readLfLines,
    log: { debug: noop, info: noop, warn: noop, error: noop },
    env: () => ({}),
  };
}

test('spec limits defaults are named and platform home resolution wins over host fallback', () => {
  assert.equal(DEFAULT_PROBE_LIMITS.commandTimeoutMs, 3_000);
  assert.equal(DEFAULT_PROBE_LIMITS.commandMaxChars, 65_536);
  assert.equal(DEFAULT_PROBE_LIMITS.versionMaxChars, 8_192);
  assert.equal(DEFAULT_PROBE_LIMITS.modelListTimeoutMs, 30_000);
  assert.equal(DEFAULT_PROBE_LIMITS.loginTimeoutMs, 60_000);
  assert.equal(DEFAULT_TRANSPORT_LIMITS.cliTimeoutMs, 3_000);
  assert.equal(DEFAULT_TRANSPORT_LIMITS.lineCleanupTimeoutMs, 50);
  assert.equal(DEFAULT_SPEC_LIMITS.probe, DEFAULT_PROBE_LIMITS);
  assert.equal(
    resolveHomeDir({ HOME: '/env/home', USERPROFILE: '/win' }, undefined, '/fallback'),
    '/env/home',
  );
  assert.equal(resolveHomeDir({ USERPROFILE: '/win' }, undefined, '/fallback'), '/win');
  assert.equal(resolveHomeDir({}, undefined, '/fallback'), '/fallback');
  assert.equal(resolveHomeDir({}, '/explicit', '/fallback'), '/explicit');
});

test('captureProcess and createCoreCliRunner accept transport limit overrides', async () => {
  const spawned: Array<Record<string, unknown>> = [];
  const fake = makeChild({ stdout: ['ok\n'] });
  await captureProcess(makeCtx(fake.child, spawned), {
    argv: ['tool'],
    killGraceMs: 1234,
  });
  assert.equal(spawned[0]?.['killGraceMs'], 1234);

  const held = makeChild({ holdExit: true });
  const timedOut = await captureProcess(makeCtx(held.child, spawned), {
    argv: ['tool'],
    timeoutMs: 5,
    killGraceMs: 4321,
  });
  assert.equal(timedOut.timedOut, true);
  assert.equal(spawned[1]?.['killGraceMs'], 4321);
});

test('loginWith honors spec probe timeout and max char caps', async () => {
  const spawned: Array<Record<string, unknown>> = [];
  const held = makeChild({ holdExit: true });
  const login = loginWith(
    makeCtx(held.child, spawned),
    { argv: ['tool', 'login'] },
    undefined,
    { stdin: { isTTY: false }, stdout: { isTTY: true } },
    { probe: { loginTimeoutMs: 10, loginMaxChars: 5 } },
  );
  assert.ok(login);
  const result = await login();
  assert.equal(result.ok, false);
  assert.match(result.detail, /login exited/);

  const noisy = makeChild({ stdout: ['abc\n', 'def\n'], exitCode: 0 });
  const capped = loginWith(
    makeCtx(noisy.child, spawned),
    { argv: ['tool', 'login'] },
    undefined,
    { stdin: { isTTY: false }, stdout: { isTTY: true } },
    { probe: { loginMaxChars: 4 } },
  );
  assert.ok(capped);
  const cappedResult = await capped();
  assert.equal(cappedResult.detail.length <= 4, true);
});
