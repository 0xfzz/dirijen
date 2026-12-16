/**
 * API JSON wire compression: large `/api/*` JSON responses are Brotli/Gzip
 * encoded when negotiated (remote-first wire efficiency), small or
 * unnegotiated responses stay identity, and SSE is never touched.
 */

import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { boot, createTestSession, post } from './helpers.ts';

interface RawReply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
}

/** Raw HTTP GET with explicit Accept-Encoding — fetch would transparently decompress. */
function rawGet(baseUrl: string, path: string, acceptEncoding?: string): Promise<RawReply> {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'GET',
        headers: {
          ...(acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding }),
          connection: 'close',
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('large API JSON is brotli/gzip compressed when negotiated and stays parseable', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());
  const ws = (await b.call('/api/workspaces', post({ name: 'Compress' }))).body;
  for (let i = 0; i < 12; i += 1) {
    await createTestSession(b, { workspaceId: ws.id, title: `Compression fixture session ${i}` });
  }

  const identity = await rawGet(b.server.url, '/api/bootstrap');
  assert.equal(identity.status, 200);
  assert.equal(identity.headers['content-encoding'], undefined, 'no negotiation = identity');
  assert.ok(
    identity.body.length > 1024,
    `fixture payload should exceed the threshold (${identity.body.length}B)`,
  );

  const br = await rawGet(b.server.url, '/api/bootstrap', 'br, gzip');
  assert.equal(br.status, 200);
  assert.equal(br.headers['content-encoding'], 'br');
  assert.ok(
    br.body.length < identity.body.length,
    `brotli (${br.body.length}B) must beat identity (${identity.body.length}B)`,
  );
  assert.deepEqual(
    JSON.parse(brotliDecompressSync(br.body).toString('utf8')),
    JSON.parse(identity.body.toString('utf8')),
  );

  const gz = await rawGet(b.server.url, '/api/bootstrap', 'gzip');
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(
    JSON.parse(gunzipSync(gz.body).toString('utf8')),
    JSON.parse(identity.body.toString('utf8')),
  );

  // Small payloads stay identity even when compression is offered.
  const small = await rawGet(b.server.url, '/api/panes', 'br, gzip');
  assert.equal(small.headers['content-encoding'], undefined);
});
