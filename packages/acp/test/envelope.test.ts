/**
 * Regression tests for ACP JSON-RPC envelope validation.
 *
 * Every frame crossing the process boundary or entering the inbound handler /
 * RPC client must be validated before it is narrowed to `RpcMessage`; malformed
 * values are dropped rather than throwing on field access.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeRpcEnvelope, decodeRpcMessage, decodeRpcResponse } from '../src/transport/envelope.ts';
import { createInboundHandler } from '../src/transport/inbound.ts';
import type { RpcMessage } from '../src/transport/protocol.ts';
import { createRpcClient } from '../src/transport/rpc.ts';
import { pump } from '../src/transport/turn.ts';

const malformedEnvelopes: unknown[] = [
  null,
  [],
  'text',
  42,
  true,
  {},
  { jsonrpc: '1.0', method: 'ping' },
  { jsonrpc: 2, method: 'ping' },
  { jsonrpc: '2.0' },
  { jsonrpc: '2.0', method: 123 },
  { jsonrpc: '2.0', id: true, method: 'ping' },
  { jsonrpc: '2.0', id: {}, method: 'ping' },
  { jsonrpc: '2.0', id: '1', method: 'ping', params: 'bad' },
  { jsonrpc: '2.0', id: '1', method: 'ping', params: null },
  { jsonrpc: '2.0', id: '1', method: 'ping', params: 5 },
  { jsonrpc: '2.0', id: '1' },
  { jsonrpc: '2.0', id: '1', method: 'ping', result: {} },
  { jsonrpc: '2.0', id: '1', result: {}, error: { code: -32000, message: 'both' } },
  { jsonrpc: '2.0', id: '1', error: { code: -32000 } },
  { jsonrpc: '2.0', id: '1', error: { code: 'bad', message: 'x' } },
  { jsonrpc: '2.0', id: '1', error: { code: -32000, message: 42 } },
  { jsonrpc: '2.0', id: '1', error: 'bad' },
  { jsonrpc: '2.0', id: '1', method: 'ping', error: { code: -32000, message: 'x' } },
  { jsonrpc: '2.0', id: 1, method: 'ping', params: [], result: null },
];

test('envelope decoders accept valid request, notification, response, and error envelopes', () => {
  const request = { jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { sessionId: 's1' } };
  const notification = { jsonrpc: '2.0', method: 'session/update', params: { update: {} } };
  const success = { jsonrpc: '2.0', id: '7', result: null };
  const failure = { jsonrpc: '2.0', id: '8', error: { code: -32602, message: 'bad', data: {} } };

  assert.deepEqual(decodeRpcEnvelope(request), request);
  assert.deepEqual(decodeRpcEnvelope(notification), notification);
  assert.deepEqual(decodeRpcEnvelope(success), success);
  assert.deepEqual(decodeRpcEnvelope(failure), failure);
  assert.deepEqual(decodeRpcMessage(JSON.stringify(request)), request);
  assert.deepEqual(decodeRpcResponse(success), success);
  assert.deepEqual(decodeRpcResponse(failure), failure);
  assert.equal(decodeRpcResponse(request), undefined);
  assert.equal(decodeRpcResponse(notification), undefined);
});

test('envelope decoders reject null, wrong JSON types, missing fields, and malformed field types', () => {
  for (const value of malformedEnvelopes) {
    assert.equal(decodeRpcEnvelope(value), undefined, `expected invalid envelope: ${String(value)}`);
    assert.equal(decodeRpcResponse(value), undefined, `expected invalid response: ${String(value)}`);
  }
  assert.equal(decodeRpcMessage('{not json'), undefined);
  assert.equal(decodeRpcMessage(''), undefined);
});

test('pump skips malformed and non-envelope frames without crashing, then continues', async () => {
  const lines = [
    '   ',
    '{bad json',
    'null',
    '[]',
    '"text"',
    '42',
    'true',
    '{}',
    '{"jsonrpc":"2.0"}',
    '{"jsonrpc":"2.0","id":"1"}',
    '{"jsonrpc":"2.0","id":1,"method":123}',
    '{"jsonrpc":"2.0","id":"1","method":"ping","params":"bad"}',
    '{"jsonrpc":"2.0","id":"1","result":{},"error":{"code":-1,"message":"both"}}',
    '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{}}}',
    '{"jsonrpc":"2.0","id":"2","method":"ping","params":[]}',
    '{"jsonrpc":"2.0","id":"3","result":{"ok":true}}',
  ];
  const handled: RpcMessage[] = [];
  await pump(
    (async function* () {
      yield* lines;
    })(),
    async (message) => {
      handled.push(message);
    },
  );

  assert.equal(handled.length, 3);
  assert.equal(handled[0]?.method, 'session/update');
  assert.equal(handled[1]?.id, '2');
  assert.equal(handled[1]?.method, 'ping');
  assert.equal(handled[2]?.id, '3');
  assert.deepEqual(handled[2]?.result, { ok: true });
});

test('inbound handler ignores malformed envelopes without throwing', async () => {
  const written: unknown[] = [];
  const rpc = createRpcClient((frame) => written.push(JSON.parse(frame)));
  const handler = createInboundHandler(rpc, { attention: () => undefined }, () => undefined);

  for (const bad of [
    null,
    [],
    'text',
    42,
    true,
    {},
    { jsonrpc: '2.0' },
    { jsonrpc: '2.0', method: 'session/update', params: 'bad' },
    { jsonrpc: '2.0', id: null, method: 'session/request_permission' },
    { jsonrpc: '2.0', id: {}, method: 'elicitation/create' },
    { jsonrpc: '2.0', id: 1, method: 42 },
    { jsonrpc: '2.0', id: 1, method: 'session/request_permission', result: {} },
  ]) {
    await handler(bad);
  }
  assert.equal(written.length, 0, 'malformed frames must not produce replies');

  await handler({ jsonrpc: '2.0', id: 5, method: 'fs/read_text_file', params: {} });
  assert.deepEqual(written, [{ jsonrpc: '2.0', id: 5, result: {} }]);
});

test('rpc.settle ignores malformed responses and settles valid result and error envelopes', async () => {
  const rpc = createRpcClient(() => undefined);
  const pending = rpc.request('work', {});
  for (const bad of [
    null,
    [],
    'text',
    42,
    {},
    { jsonrpc: '1.0', id: '1', result: {} },
    { jsonrpc: '2.0' },
    { jsonrpc: '2.0', id: null, result: {} },
    { jsonrpc: '2.0', id: '1' },
    { jsonrpc: '2.0', id: '1', method: 'request' },
    { jsonrpc: '2.0', id: '1', result: {}, error: { code: -1, message: 'both' } },
    { jsonrpc: '2.0', id: '1', error: { code: -1 } },
    { jsonrpc: '2.0', id: '1', error: 'bad' },
  ]) {
    assert.equal(rpc.settle(bad), false);
  }
  assert.equal(rpc.pendingCount?.(), 1);
  assert.equal(rpc.settle({ jsonrpc: '2.0', id: '1', result: { ok: true } }), true);
  assert.deepEqual((await pending).result, { ok: true });

  const failing = rpc.request('other', {});
  assert.equal(rpc.settle({ jsonrpc: '2.0', id: '2', error: { code: -32602, message: 'refused' } }), true);
  assert.deepEqual((await failing).error, { code: -32602, message: 'refused' });
});
