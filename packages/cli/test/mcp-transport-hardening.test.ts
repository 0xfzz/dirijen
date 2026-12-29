import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createMcpServer, runMcpStdio, toolSpecFor } from '../src/mcp/index.ts';
import { fcParams } from './setup-fc.ts';

function request(id: number): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' });
}

async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('R20D direct MCP messages reject oversized frames without invoking a method', async () => {
  const server = createMcpServer({ tools: [], maxFrameBytes: 128 });
  const oversize = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'unknown', padding: 'x'.repeat(256) });
  const rejected = await server.handleMessage(oversize);
  assert.ok(rejected);
  assert.equal(rejected['id'], null);
  assert.equal((rejected['error'] as { code: number }).code, -32600);
  assert.match(String((rejected['error'] as { message: string }).message), /128 UTF-8 bytes/);

  const accepted = await server.handleMessage(request(2));
  assert.deepEqual(accepted, { jsonrpc: '2.0', id: 2, result: {} });
  await server.close();
});

test('R20D stdio discards a split oversized frame and accepts the next valid frame', async () => {
  const server = createMcpServer({ tools: [] });
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split('\n')) if (line !== '') lines.push(line);
  });
  const oversized = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'unknown',
    padding: 'x'.repeat(256),
  });
  input.write(oversized.slice(0, 80));
  input.write(`${oversized.slice(80)}\n${request(2)}\n`);
  input.end();
  await runMcpStdio(server, { streams: { input, output }, maxFrameBytes: 128 });

  const responses = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(responses.length, 2);
  const first = responses[0];
  assert.ok(first);
  assert.equal(first['id'], null);
  assert.equal((first['error'] as { code: number }).code, -32600);
  assert.equal(responses[1]?.['id'], 2);
  assert.deepEqual(responses[1]?.['result'], {});
});

test('R20D UTF-8 frames and ids survive arbitrary byte chunking', async () => {
  const inputText = [1, 2, 3]
    .map((id) =>
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'ping',
        params: { label: id === 2 ? 'unicode-λ-🙂' : 'ascii' },
      }),
    )
    .join('\n');
  const bytes = Buffer.from(`${inputText}\n`, 'utf8');
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 19 }), async (chunkSize) => {
      const chunks: Buffer[] = [];
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        chunks.push(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
      }
      const input = Readable.from(chunks);
      const output = new PassThrough();
      let responseText = '';
      output.on('data', (chunk: Buffer) => {
        responseText += chunk.toString('utf8');
      });
      const server = createMcpServer({ tools: [] });
      await runMcpStdio(server, { streams: { input, output } });
      const responses = responseText
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      assert.deepEqual(responses.map((response) => response['id']).sort(), [1, 2, 3]);
      assert.ok(responses.every((response) => response['error'] === undefined));
    }),
    { ...fcParams, numRuns: 30 },
  );
});

test('R20D stdio bounds concurrency and pending work without dropping admitted calls', async () => {
  const spec = toolSpecFor('recall_sessions');
  assert.ok(spec);
  let started = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const server = createMcpServer({
    tools: [
      {
        spec,
        handler: async () => {
          started += 1;
          await gate;
          return { started };
        },
      },
    ],
  });
  const input = new PassThrough();
  const output = new PassThrough();
  const responses: Array<Record<string, unknown>> = [];
  let buffer = '';
  output.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line !== '') responses.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  const running = runMcpStdio(server, {
    streams: { input, output },
    maxConcurrentRequests: 1,
    maxPendingRequests: 1,
  });
  try {
    for (const id of [1, 2, 3]) {
      input.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'recall_sessions', arguments: {} },
        })}\n`,
      );
    }
    await until(() => responses.some((response) => response['id'] === 3), 'the overload response arrives');
    assert.equal(started, 1);
    const overflow = responses.find((response) => response['id'] === 3);
    assert.ok(overflow);
    assert.equal(overflow['id'], 3);
    assert.equal((overflow['error'] as { code: number }).code, -32600);
    assert.match(String((overflow['error'] as { message: string }).message), /1 pending requests/);

    release();
    await until(() => responses.length === 3, 'both admitted calls complete');
    assert.equal(started, 2);
    for (const id of [1, 2]) {
      const response = responses.find((candidate) => candidate['id'] === id);
      assert.ok(response?.['result']);
    }
  } finally {
    release();
    input.end();
    await running;
  }
});
