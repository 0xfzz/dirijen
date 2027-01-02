/**
 * JSON-RPC codec invariants for `createRpcClient`: request frames serialize
 * the exact method/params, responses settle only their own request (in any
 * order), notifications carry no id, and malformed settle inputs are inert.
 * Params/results are arbitrary JSON values; expectations go through a
 * JSON round-trip so `-0` and key ordering cannot skew the oracle.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createRpcClient } from '../src/transport/rpc.ts';
import { fcParams } from './setup-fc.ts';

const jsonRoundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

test('property: a request frame round-trips method and params, and its response settles it', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string({ unit: 'binary' }),
      fc.jsonValue(),
      fc.jsonValue(),
      async (method, params, result) => {
        const frames: string[] = [];
        const rpc = createRpcClient((frame) => frames.push(frame));
        const pending = rpc.request(method, params);

        assert.equal(frames.length, 1);
        const frame = JSON.parse(frames[0] ?? '') as Record<string, unknown>;
        assert.deepEqual(frame, { jsonrpc: '2.0', id: '1', method, params: jsonRoundTrip(params) });

        assert.equal(rpc.settle({ jsonrpc: '2.0', id: '1', result }), true);
        const answered = await pending;
        assert.deepEqual(jsonRoundTrip(answered.result), jsonRoundTrip(result));
      },
    ),
    fcParams,
  );
});

test('property: out-of-order responses settle their own requests; foreign frames settle nothing', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string({ unit: 'binary' }), fc.string({ unit: 'binary' }), async (first, second) => {
      const rpc = createRpcClient(() => undefined);
      const a = rpc.request(first, null);
      const b = rpc.request(second, null);

      // Constructively foreign ids and request-shaped frames settle nothing.
      assert.equal(rpc.settle({ jsonrpc: '2.0', id: '1-foreign' }), false);
      assert.equal(rpc.settle({ jsonrpc: '2.0', id: '1', method: 'peer/request' }), false);
      assert.equal(rpc.settle({ jsonrpc: '2.0' }), false);

      assert.equal(rpc.settle({ jsonrpc: '2.0', id: '2', result: { which: 'second' } }), true);
      assert.equal(rpc.settle({ jsonrpc: '2.0', id: '1', result: { which: 'first' } }), true);
      assert.deepEqual((await a).result, { which: 'first' });
      assert.deepEqual((await b).result, { which: 'second' });
      assert.equal(
        rpc.settle({ jsonrpc: '2.0', id: '1', result: {} }),
        false,
        'a settled id cannot settle twice',
      );
    }),
    fcParams,
  );
});

test('property: a notification frame carries method and params and no id', async () => {
  await fc.assert(
    fc.property(fc.string({ unit: 'binary' }), fc.jsonValue(), (method, params) => {
      const frames: string[] = [];
      const rpc = createRpcClient((frame) => frames.push(frame));
      rpc.notify(method, params);
      const frame = JSON.parse(frames[0] ?? '') as Record<string, unknown>;
      assert.deepEqual(frame, { jsonrpc: '2.0', method, params: jsonRoundTrip(params) });
      assert.equal('id' in frame, false);
    }),
    fcParams,
  );
});
