/**
 * Parity tests for the shared JSONL JSON-RPC stdio stack: harness-kit's
 * `startJsonRpcStdioTransport` and ACP's `openAcpProcess` + `createRpcClient`
 * must agree on spawn env/PWD sync, framing, request/response, timeout, abort,
 * EOF/exit latching, and close cleanup.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLfLines, startJsonRpcStdioTransport } from '@dirijen/harness-kit';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { Effect, Exit, Scope } from 'effect';
import { TestClock } from 'effect/testing';
import { openAcpProcess } from '../src/transport/turn.ts';

function makeStream() {
  const chunks: string[] = [];
  let waiter: ((result: IteratorResult<string>) => void) | null = null;
  let closed = false;
  const stream: ByteStream = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<string>> {
          const chunk = chunks.shift();
          if (chunk !== undefined) return Promise.resolve({ done: false, value: chunk });
          if (closed) return Promise.resolve({ done: true, value: undefined });
          return new Promise<IteratorResult<string>>((resolve) => {
            waiter = resolve;
          });
        },
        return: async () => {
          closed = true;
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  return {
    stream,
    push(chunk: string) {
      const waiting = waiter;
      waiter = null;
      if (waiting) waiting({ done: false, value: chunk });
      else chunks.push(chunk);
    },
    end() {
      closed = true;
      const waiting = waiter;
      waiter = null;
      if (waiting) waiting({ done: true, value: undefined });
    },
  };
}

function makeFakeStdio(onWrite: (frame: string) => void) {
  const stdout = makeStream();
  const stderr = makeStream();
  let resolveExit: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  const written: string[] = [];
  let stops = 0;
  let ends = 0;
  const child: Child = {
    pid: 1234,
    stdout: stdout.stream,
    stderr: stderr.stream,
    exited,
    write(data) {
      written.push(data);
      onWrite(data);
      return true;
    },
    end() {
      ends += 1;
    },
    kill() {},
    async stop() {
      stops += 1;
      stdout.end();
      stderr.end();
      resolveExit(0);
      return 0;
    },
  };
  return {
    child,
    stdout,
    stderr,
    written,
    finish: (code: number) => resolveExit(code),
    get stops() {
      return stops;
    },
    get ends() {
      return ends;
    },
  };
}

interface SpawnRecord {
  cmd: string;
  args: string[];
  opts: Record<string, unknown>;
}

function makeCtx(child: Child): { ctx: AdapterCtx; spawned: () => SpawnRecord | undefined } {
  let record: SpawnRecord | undefined;
  const noop = () => {};
  const ctx = {
    spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
      record = { cmd, args, opts };
      return child;
    },
    lines: readLfLines,
    log: { debug: noop, info: noop, warn: noop, error: noop },
  } as unknown as AdapterCtx;
  return { ctx, spawned: () => record };
}

async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

async function makeClock(): Promise<{ clock: TestClock.TestClock; close(): Promise<void> }> {
  const scope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(scope)));
  return { clock, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
}

const replyFor = (frame: string): string | undefined => {
  const message = JSON.parse(frame) as { id?: unknown; method?: unknown };
  if (message.method === 'ping') {
    return `${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } })}\n`;
  }
  return undefined;
};

test('stdio parity — request/response and LF framing match', async () => {
  // harness-kit transport
  const harnessChild = makeFakeStdio((frame) => {
    const reply = replyFor(frame);
    if (reply) {
      const mid = Math.floor(reply.length / 2);
      harnessChild.stdout.push(reply.slice(0, mid));
      harnessChild.stdout.push(reply.slice(mid));
    }
  });
  const harnessCtx = makeCtx(harnessChild.child);
  let transport!: ReturnType<typeof startJsonRpcStdioTransport>;
  transport = startJsonRpcStdioTransport({
    ctx: harnessCtx.ctx,
    argv: ['tool'],
    label: 'parity',
    lineReader: readLfLines,
    onMessage: (record) => {
      if (typeof record['id'] === 'string') transport.resolvePending(record['id'], record['result']);
    },
  });
  try {
    const result = await transport.request<{ ok: boolean }>(
      'req-1',
      'ping-call',
      { jsonrpc: '2.0', id: 'req-1', method: 'ping', params: {} },
      { timeoutMs: 5_000 },
    );
    assert.deepEqual(result, { ok: true });
    assert.equal(harnessChild.written.length, 1);
    assert.equal(harnessChild.written[0]?.endsWith('\n'), true);
    assert.equal(harnessChild.written[0]?.trim().split('\n').length, 1);
  } finally {
    await transport.close();
  }

  // ACP transport
  const acpChild = makeFakeStdio((frame) => {
    const reply = replyFor(frame);
    if (reply) {
      const mid = Math.floor(reply.length / 2);
      acpChild.stdout.push(reply.slice(0, mid));
      acpChild.stdout.push(reply.slice(mid));
    }
  });
  const acpCtx = makeCtx(acpChild.child);
  const proc = openAcpProcess(acpCtx.ctx, {
    argv: ['tool'],
    attention: () => undefined,
    markers: [],
  });
  try {
    const reply = await proc.rpc.request('ping', {}, { timeoutMs: 5_000 });
    assert.deepEqual(reply.result, { ok: true });
    assert.equal(acpChild.written.length, 1);
    assert.equal(acpChild.written[0]?.endsWith('\n'), true);
    assert.equal(acpChild.written[0]?.trim().split('\n').length, 1);
    const sent = JSON.parse(acpChild.written[0] ?? '') as Record<string, unknown>;
    assert.equal(sent['jsonrpc'], '2.0');
    assert.equal(sent['method'], 'ping');
  } finally {
    await proc.child.stop();
  }
});

test('stdio parity — spawn env syncs PWD and keeps injected env identical', async () => {
  const harnessChild = makeFakeStdio(() => {});
  const harnessCtx = makeCtx(harnessChild.child);
  const transport = startJsonRpcStdioTransport({
    ctx: harnessCtx.ctx,
    argv: ['tool', '--flag'],
    cwd: '/workspace',
    env: { KEEP: 'yes', PWD: '/old' },
    label: 'env-parity',
    onMessage: () => {},
  });
  try {
    const spawn = harnessCtx.spawned();
    assert.equal(spawn?.cmd, 'tool');
    assert.deepEqual(spawn?.args, ['--flag']);
    assert.equal(spawn?.opts['cwd'], '/workspace');
    assert.deepEqual(spawn?.opts['env'], { KEEP: 'yes', PWD: '/workspace' });
  } finally {
    await transport.close();
  }

  const acpChild = makeFakeStdio(() => {});
  const acpCtx = makeCtx(acpChild.child);
  const proc = openAcpProcess(acpCtx.ctx, {
    argv: ['tool', '--flag'],
    cwd: '/workspace',
    env: { KEEP: 'yes', PWD: '/old' },
    attention: () => undefined,
    markers: [],
  });
  try {
    const spawn = acpCtx.spawned();
    assert.equal(spawn?.cmd, 'tool');
    assert.deepEqual(spawn?.args, ['--flag']);
    assert.equal(spawn?.opts['cwd'], '/workspace');
    assert.deepEqual(spawn?.opts['env'], { KEEP: 'yes', PWD: '/workspace' });
  } finally {
    await proc.child.stop();
  }

  // Empty cwd leaves env/PWD untouched and no signal is forwarded.
  const emptyChild = makeFakeStdio(() => {});
  const emptyCtx = makeCtx(emptyChild.child);
  const emptyProc = openAcpProcess(emptyCtx.ctx, {
    argv: ['tool'],
    cwd: '',
    env: { PWD: '/old' },
    attention: () => undefined,
    markers: [],
  });
  try {
    const spawn = emptyCtx.spawned();
    assert.equal(spawn?.opts['cwd'], '');
    assert.deepEqual(spawn?.opts['env'], { PWD: '/old' });
    assert.equal('signal' in (spawn?.opts ?? {}), false);
  } finally {
    await emptyProc.child.stop();
  }
});

test('stdio parity — timeout and abort reject pending and clean up identically', async () => {
  const { clock, close: closeClock } = await makeClock();
  const harnessChild = makeFakeStdio(() => {});
  const harnessCtx = makeCtx(harnessChild.child);
  const transport = startJsonRpcStdioTransport({
    ctx: harnessCtx.ctx,
    argv: ['tool'],
    label: 'timeout-parity',
    onMessage: () => {},
    clock,
  });
  const acpChild = makeFakeStdio(() => {});
  const acpCtx = makeCtx(acpChild.child);
  const proc = openAcpProcess(acpCtx.ctx, {
    argv: ['tool'],
    attention: () => undefined,
    markers: [],
    clock,
  });
  try {
    const harnessTimeout = transport.request('slow', 'slow-call', {}, { timeoutMs: 50 });
    const acpTimeout = proc.rpc.request('slow', {}, { timeoutMs: 50 });
    await flushMicrotasks();
    await Effect.runPromise(clock.adjust(50));
    await flushMicrotasks();
    await assert.rejects(harnessTimeout, /slow-call: no response within 50ms/);
    await assert.rejects(acpTimeout, { code: 'INVALID_STATE', message: /slow: no response within 50ms/ });
    assert.equal(transport.resolvePending('slow', { late: true }), false);
    assert.equal(proc.rpc.settle({ jsonrpc: '2.0', id: '1', result: { late: true } }), false);

    const harnessAbort = new AbortController();
    const harnessPending = transport.request('abort', 'abort-call', {}, { signal: harnessAbort.signal });
    harnessAbort.abort();
    await assert.rejects(harnessPending, /abort-call: request was aborted/);
    assert.equal(transport.resolvePending('abort', { late: true }), false);

    const acpAbort = new AbortController();
    const acpPending = proc.rpc.request('abort', {}, { signal: acpAbort.signal });
    acpAbort.abort();
    await assert.rejects(acpPending, { code: 'INVALID_STATE', message: /abort: request was aborted/ });
    assert.equal(proc.rpc.pendingCount?.(), 0);
  } finally {
    await transport.close();
    await proc.child.stop();
    await closeClock();
  }
});

test('stdio parity — stdout EOF and child exit reject pending and latch transport', async () => {
  // EOF path
  const harnessEofChild = makeFakeStdio(() => {});
  const harnessEofCtx = makeCtx(harnessEofChild.child);
  const eofTransport = startJsonRpcStdioTransport({
    ctx: harnessEofCtx.ctx,
    argv: ['tool'],
    label: 'eof-parity',
    onMessage: () => {},
  });
  const acpEofChild = makeFakeStdio(() => {});
  const acpEofCtx = makeCtx(acpEofChild.child);
  const eofProc = openAcpProcess(acpEofCtx.ctx, {
    argv: ['tool'],
    attention: () => undefined,
    markers: [],
  });
  try {
    const harnessPending = eofTransport.request('eof-req', 'eof-call', {});
    const acpPending = eofProc.rpc.request('eof-call', {});
    await flushMicrotasks();
    harnessEofChild.stdout.end();
    acpEofChild.stdout.end();
    await flushMicrotasks(40);
    await assert.rejects(harnessPending, /eof-parity exited/);
    await assert.rejects(eofTransport.request('late', 'late-call', {}), /late-call: eof-parity exited/);
    await assert.rejects(acpPending, {
      code: 'INVALID_STATE',
      message: /eof-call: the ACP agent stdout closed/,
    });
    await assert.rejects(eofProc.rpc.request('late', {}), {
      code: 'INVALID_STATE',
      message: /late: the ACP agent stdout closed/,
    });
  } finally {
    await eofTransport.close();
    await eofProc.child.stop();
  }

  // Child exit path
  const harnessExitChild = makeFakeStdio(() => {});
  const harnessExitCtx = makeCtx(harnessExitChild.child);
  const exitTransport = startJsonRpcStdioTransport({
    ctx: harnessExitCtx.ctx,
    argv: ['tool'],
    label: 'exit-parity',
    onMessage: () => {},
  });
  const acpExitChild = makeFakeStdio(() => {});
  const acpExitCtx = makeCtx(acpExitChild.child);
  const exitProc = openAcpProcess(acpExitCtx.ctx, {
    argv: ['tool'],
    attention: () => undefined,
    markers: [],
  });
  try {
    const harnessPending = exitTransport.request('exit-req', 'exit-call', {});
    const acpPending = exitProc.rpc.request('exit-call', {});
    harnessExitChild.finish(7);
    acpExitChild.finish(3);
    await exitTransport.exited;
    await flushMicrotasks(40);
    await assert.rejects(harnessPending, /exit-parity exited with code 7/);
    await assert.rejects(
      exitTransport.request('late', 'late-call', {}),
      /late-call: exit-parity exited with code 7/,
    );
    await assert.rejects(acpPending, { code: 'INVALID_STATE', message: /exit-call: the ACP agent exited/ });
    await assert.rejects(exitProc.rpc.request('late', {}), {
      code: 'INVALID_STATE',
      message: /late: the ACP agent exited/,
    });
  } finally {
    await exitTransport.close();
    await exitProc.child.stop();
  }
});

test('stdio parity — close rejects pending, stops once, and refuses later requests', async () => {
  const harnessChild = makeFakeStdio(() => {});
  const harnessCtx = makeCtx(harnessChild.child);
  const transport = startJsonRpcStdioTransport({
    ctx: harnessCtx.ctx,
    argv: ['tool'],
    label: 'close-parity',
    onMessage: () => {},
  });
  const pending = transport.request('pending', 'pending-call', {});
  await transport.close();
  await transport.close();
  await assert.rejects(pending, /pending-call: close-parity closed/);
  assert.equal(harnessChild.stops, 1);
  assert.equal(harnessChild.ends, 1);
  await assert.rejects(transport.request('late', 'late-call', {}), /late-call: close-parity is closed/);

  // ACP's close latch lives on the RPC client; child stop cleans the tree once.
  const acpChild = makeFakeStdio(() => {});
  const acpCtx = makeCtx(acpChild.child);
  const proc = openAcpProcess(acpCtx.ctx, {
    argv: ['tool'],
    attention: () => undefined,
    markers: [],
  });
  const acpPending = proc.rpc.request('pending-call', {});
  proc.rpc.rejectAll('close-parity closed');
  await assert.rejects(acpPending, {
    code: 'INVALID_STATE',
    message: /pending-call: close-parity closed/,
  });
  await assert.rejects(proc.rpc.request('late-call', {}), {
    code: 'INVALID_STATE',
    message: /late-call: close-parity closed/,
  });
  assert.equal(proc.rpc.pendingCount?.(), 0);
  await proc.child.stop();
  assert.equal(acpChild.stops, 1);
});
