/**
 * Characterization tests for the shared `captureProcess` helper: line/raw
 * aggregation, PWD env sync, stderr merge/cap, timeout/abort cleanup, and
 * exactly-once child stop.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { captureProcess, readLfLines } from '../src/index.ts';

function makeChild(opts: {
  stdout?: string[];
  stderr?: string[];
  exitCode?: number;
  holdExit?: boolean;
  onWrite?: (data: string) => void;
  onEnd?: () => void;
}): { child: Child; finish: (code?: number) => void; stops: () => number } {
  let resolveExit: (code: number) => void = () => {};
  const exited = opts.holdExit
    ? new Promise<number>((resolve) => {
        resolveExit = resolve;
      })
    : Promise.resolve(opts.exitCode ?? 0);
  const stream = (chunks: string[] | undefined): ByteStream => ({
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks ?? []) yield chunk;
    },
  });
  let stops = 0;
  const child: Child = {
    pid: 1,
    stdout: stream(opts.stdout),
    stderr: stream(opts.stderr),
    exited,
    write: (data) => {
      opts.onWrite?.(data);
      return true;
    },
    end: () => opts.onEnd?.(),
    kill: () => {},
    stop: async () => {
      stops += 1;
      resolveExit(opts.exitCode ?? 0);
      return opts.exitCode ?? 0;
    },
  };
  return {
    child,
    finish: (code = opts.exitCode ?? 0) => resolveExit(code),
    stops: () => stops,
  };
}

function makeCtx(child: Child, spawned?: Array<Record<string, unknown>>): AdapterCtx {
  const noop = () => {};
  return {
    spawn: (_cmd: string, _args: string[], opts: Record<string, unknown>) => {
      spawned?.push(opts);
      return child;
    },
    lines: readLfLines,
    log: { debug: noop, info: noop, warn: noop, error: noop },
  } as unknown as AdapterCtx;
}

test('captureProcess aggregates lines, syncs PWD, merges stderr, and stops child once', async () => {
  const spawned: Array<Record<string, unknown>> = [];
  const fake = makeChild({
    stdout: ['first\n', 'second'],
    stderr: ['warn\n'],
    exitCode: 0,
  });
  const result = await captureProcess(makeCtx(fake.child, spawned), {
    argv: ['tool', '--flag'],
    cwd: '/workspace',
    env: { KEEP: '1', PWD: '/old' },
    capture: 'lines',
  });
  assert.equal(result.stdout, 'first\nsecond\n');
  assert.equal(result.stderr, 'warn\n');
  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  assert.equal(spawned[0]?.['cwd'], '/workspace');
  assert.deepEqual(spawned[0]?.['env'], { KEEP: '1', PWD: '/workspace' });
  assert.equal(fake.stops(), 1);

  const merged = await captureProcess(makeCtx(makeChild({ stdout: ['a\n'], stderr: ['b\n'] }).child), {
    argv: ['tool'],
    capture: 'lines',
    mergeStreams: true,
    maxChars: 4,
  });
  assert.equal(merged.stdout, 'a\nb\n');
  assert.equal(merged.stderr, '');
});

test('captureProcess raw mode preserves text and timeout/abort return flags without hanging', async () => {
  const raw = await captureProcess(
    makeCtx(makeChild({ stdout: ['out'], stderr: ['err'], exitCode: 3 }).child),
    {
      argv: ['tool'],
      capture: 'raw',
    },
  );
  assert.equal(raw.stdout, 'out');
  assert.equal(raw.stderr, 'err');
  assert.equal(raw.exitCode, 3);

  const held = makeChild({ stdout: [], holdExit: true });
  const timedOut = await captureProcess(makeCtx(held.child), {
    argv: ['tool'],
    capture: 'raw',
    timeoutMs: 10,
  });
  assert.equal(timedOut.timedOut, true);
  assert.equal(held.stops(), 1);

  let spawned = 0;
  const preAborted = await captureProcess(
    {
      ...makeCtx(held.child),
      spawn: () => {
        spawned += 1;
        return held.child;
      },
    },
    { argv: ['tool'], signal: AbortSignal.abort(new Error('stop')) },
  );
  assert.equal(preAborted.aborted, true);
  assert.equal(spawned, 0);
});
