/**
 * Effect lifecycle guarantees for ACP JSON-RPC waiters and the typed handshake
 * pipeline: timed-out/aborted requests leave no pending entries behind.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { Cause, Effect, Exit, Option } from 'effect';
import { type AcpAdapterSpec, defineAcpAdapter } from '../src/index.ts';
import { establishSession, establishSessionEffect } from '../src/transport/handshake.ts';
import type { RpcMessage } from '../src/transport/protocol.ts';
import { createRpcClient } from '../src/transport/rpc.ts';

test('rpc request timeout rejects and removes the pending entry', async () => {
  const rpc = createRpcClient(() => undefined, { requestTimeoutMs: 20 });
  await assert.rejects(rpc.request('slow/method', {}), {
    code: 'INVALID_STATE',
    message: /slow\/method: no response within 20ms/,
  });
  assert.equal(rpc.pendingCount?.(), 0);
  assert.equal(
    rpc.settle({ jsonrpc: '2.0', id: '1', result: { late: true } }),
    false,
    'a late response must not settle a timed-out request',
  );
});

test('rpc abort signal interrupts the waiter and removes the pending entry', async () => {
  const rpc = createRpcClient(() => undefined);
  const controller = new AbortController();
  const pending = rpc.request('slow/abort', {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { code: 'INVALID_STATE', message: /request was aborted/ });
  assert.equal(rpc.pendingCount?.(), 0);
});

test('establishSessionEffect exposes model rejection as a typed handshake failure', async () => {
  const rpc = createRpcClient((frame) => {
    const message = JSON.parse(frame) as RpcMessage & { method?: string; id?: string };
    const id = message.id ?? '';
    queueMicrotask(() => {
      if (message.method === 'initialize') {
        rpc.settle({
          jsonrpc: '2.0',
          id,
          result: { agentCapabilities: {} },
        });
      } else if (message.method === 'session/new') {
        rpc.settle({
          jsonrpc: '2.0',
          id,
          result: { sessionId: 's-1', modes: { availableModes: [] } },
        });
      } else if (message.method === 'session/set_model') {
        rpc.settle({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'model refused' },
        });
      }
    });
  });

  const exit = await Effect.runPromiseExit(
    establishSessionEffect(rpc, {
      cwd: '/workspace',
      model: 'nope',
      models: {
        set: { method: 'session/set_model', params: ({ session, model }) => ({ sessionId: session, model }) },
      },
    }),
  );
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  assert.equal(failure.value._tag, 'AcpModelRejectedError');

  await assert.rejects(
    establishSession(rpc, {
      cwd: '/workspace',
      model: 'nope',
      models: {
        set: { method: 'session/set_model', params: ({ session, model }) => ({ sessionId: session, model }) },
      },
    }),
    { code: 'MODEL_REJECTED' },
  );
});

test('a mid-handshake rejection tears down the spawned ACP child', async () => {
  const stdout = (() => {
    const buffered: string[] = [];
    let waiter: ((result: IteratorResult<string>) => void) | null = null;
    let ended = false;
    const push = (line: string): void => {
      if (waiter !== null) {
        const resolve = waiter;
        waiter = null;
        resolve({ done: false, value: line });
      } else {
        buffered.push(line);
      }
    };
    const end = (): void => {
      ended = true;
      if (waiter !== null) {
        const resolve = waiter;
        waiter = null;
        resolve({ done: true, value: undefined });
      }
    };
    const stream: ByteStream = {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<string>> {
            const line = buffered.shift();
            if (line !== undefined) return Promise.resolve({ done: false, value: line });
            if (ended) return Promise.resolve({ done: true, value: undefined });
            return new Promise<IteratorResult<string>>((resolve) => {
              waiter = resolve;
            });
          },
        };
      },
    };
    return { stream, push, end };
  })();
  const stderr: ByteStream = { async *[Symbol.asyncIterator]() {} };

  let stopCalls = 0;
  const child: Child = {
    pid: undefined,
    stdout: stdout.stream,
    stderr,
    exited: new Promise<number>(() => {}),
    write(frame: string) {
      const message = JSON.parse(frame) as { id?: string; method?: string };
      if (message.id === undefined || message.method === undefined) return true;
      if (message.method === 'initialize') {
        stdout.push(
          `${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { agentCapabilities: {} } })}\n`,
        );
      } else if (message.method === 'session/new') {
        stdout.push(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { sessionId: 's-1', modes: { availableModes: [] } },
          })}\n`,
        );
      } else if (message.method === 'session/set_model') {
        stdout.push(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32602, message: 'model refused' },
          })}\n`,
        );
      }
      return true;
    },
    end() {},
    kill() {},
    async stop() {
      stopCalls += 1;
      stdout.end();
      return 0;
    },
  };
  const base = createCtx({ quiet: true });
  const ctx: AdapterCtx = { ...base, spawn: () => child };
  const spec: AcpAdapterSpec = {
    id: 'acp-cleanup',
    name: 'ACP Cleanup',
    tier: 'T0',
    probe: { binary: 'node' },
    capabilities: { streaming: true, resume: false, mcp: false },
    argv: ['node', 'fake-acp.mjs'],
    attention: {
      structured: true,
      kinds: ['permission'],
      persistence: 'none',
      policyBinding: false,
      onNoAnswer: 'deny',
    },
    models: {
      set: {
        method: 'session/set_model',
        params: ({ session, model }) => ({ sessionId: session, modelId: model }),
      },
    },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  };
  const adapter = defineAcpAdapter(spec, { ctx });
  await assert.rejects(adapter.openSession!({ sessionId: 's-1', cwd: '/workspace', model: 'nope' }), {
    code: 'MODEL_REJECTED',
  });
  assert.equal(stopCalls, 1, 'handshake failure stops the child exactly once');
});
