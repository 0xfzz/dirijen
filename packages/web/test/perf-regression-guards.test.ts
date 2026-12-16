/**
 * Deterministic performance & regression guards for optimizations verified by
 * the `@dirijen/web` benchmark suite.
 */

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import { createServerHookPipeline } from '@dirijen/web-sdk/server';
import { createMarkedLexer } from '../src/client/lib/engines/markdown.ts';
import { createFolder } from '../src/client/thread/fold.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { createStaticFetch } from '../src/server/static.ts';

const PUBLIC_DIR = join(import.meta.dirname, '..', 'public');

test('bundle regression guard: public/app.js stays within raw and gzip size budgets', async () => {
  const appPath = join(PUBLIC_DIR, 'app.js');
  assert.ok(existsSync(appPath), 'public/app.js must be built');
  const raw = await readFile(appPath);
  const gzipped = gzipSync(raw, { level: 9 });
  assert.ok(raw.byteLength <= 700 * 1024, `public/app.js raw bytes ${raw.byteLength} exceeded 700 KB budget`);
  assert.ok(
    gzipped.byteLength <= 200 * 1024,
    `public/app.js gzip bytes ${gzipped.byteLength} exceeded 200 KB budget`,
  );
});

test('static server serves ETag/304, br/gzip compression, and no-cache for app.js/icons while chunks stay immutable', async () => {
  const serve = createStaticFetch(PUBLIC_DIR);

  const appRes = await serve(
    new Request('http://example.com/app.js', { headers: { 'accept-encoding': 'br, gzip' } }),
    '/app.js',
  );
  assert.ok(appRes !== null);
  assert.equal(appRes.status, 200);
  const etag = appRes.headers.get('etag');
  assert.ok(etag?.startsWith('W/"'), 'app.js must return weak ETag');
  if (etag === null) assert.fail('missing ETag');
  assert.equal(appRes.headers.get('cache-control'), 'no-cache');
  assert.equal(appRes.headers.get('content-encoding'), 'br');

  const notModified = await serve(
    new Request('http://example.com/app.js', { headers: { 'if-none-match': etag } }),
    '/app.js',
  );
  assert.ok(notModified !== null);
  assert.equal(notModified.status, 304);

  const iconRes = await serve(new Request('http://example.com/icons/icon-192.png'), '/icons/icon-192.png');
  assert.ok(iconRes !== null);
  assert.equal(iconRes.status, 200);
  assert.match(iconRes.headers.get('cache-control') ?? '', /no-cache/);
});

test('chunk asset over the 2MB identity threshold serves a precompressed sibling (shared weak ETag)', async (t) => {
  const { precompressAssets } = createRequire(import.meta.url)('../build.mjs') as {
    precompressAssets(dir: string): Promise<number>;
  };
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-perf-static-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'chunks'), { recursive: true });
  const pathname = '/chunks/large-test.wasm';
  await writeFile(join(dir, pathname), Buffer.alloc(3 * 1024 * 1024, 0x5a));
  await precompressAssets(dir);

  const serve = createStaticFetch(dir);
  assert.ok(existsSync(join(dir, pathname)), 'large asset must exist');
  assert.ok(existsSync(`${join(dir, pathname)}.br`), 'large asset must have a .br sibling');

  const brRes = await serve(
    new Request(`http://example.com${pathname}`, { headers: { 'accept-encoding': 'br' } }),
    pathname,
  );
  assert.ok(brRes !== null);
  assert.equal(brRes.status, 200);
  assert.equal(brRes.headers.get('content-encoding'), 'br');
  assert.equal(brRes.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  const etag = brRes.headers.get('etag');
  assert.ok(etag?.startsWith('W/"'), 'viewer WASM must return a weak ETag');
  if (etag === null) assert.fail('missing ETag');

  const gzRes = await serve(
    new Request(`http://example.com${pathname}`, { headers: { 'accept-encoding': 'gzip' } }),
    pathname,
  );
  assert.ok(gzRes !== null);
  assert.equal(gzRes.headers.get('content-encoding'), 'gzip');
  assert.equal(gzRes.headers.get('etag'), etag, 'one weak ETag is shared across encoding variants');

  const notModified = await serve(
    new Request(`http://example.com${pathname}`, { headers: { 'if-none-match': etag } }),
    pathname,
  );
  assert.ok(notModified !== null);
  assert.equal(notModified.status, 304);
});

test('fold preserves structural identity for untouched seeded messages and batches frame clones', () => {
  const seed: Message[] = [
    {
      id: 'm1',
      sessionId: 's1',
      seq: 1,
      at: 1000,
      role: 'user',
      blocks: [{ type: 'text', text: 'hello' }],
    },
    {
      id: 'm2',
      sessionId: 's1',
      seq: 2,
      at: 1001,
      turnId: 't1',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'hi' }],
    },
  ];
  const folder = createFolder(seed);

  const delta1: StreamItem = {
    stream: 'agent',
    adapterId: 'demo',
    parentSessionId: null,
    sessionId: 's1',
    turnId: 't1',
    seq: 3,
    at: 1002,
    event: { type: 'text.delta', text: ' there' },
  };
  const delta2: StreamItem = {
    ...delta1,
    seq: 4,
    event: { type: 'text.delta', text: '!' },
  };

  folder.apply(delta1);
  folder.apply(delta2);
  const frame1 = folder.messages();
  assert.strictEqual(frame1[0], seed[0], 'untouched seeded user message keeps identity');
  assert.notStrictEqual(frame1[1], seed[1], 'mutated trailing message gets a new reference');
  assert.equal((frame1[1]?.blocks[0] as { text?: string })?.text, 'hi there!');

  folder.apply({ ...delta1, seq: 5, event: { type: 'text.delta', text: '?' } });
  const frame2 = folder.messages();
  assert.strictEqual(frame2[0], frame1[0], 'untouched message remains referentially stable across frames');
  assert.notStrictEqual(
    frame2[1],
    frame1[1],
    'next frame produces a fresh message object without mutating frame1',
  );
  assert.equal((frame1[1]?.blocks[0] as { text?: string })?.text, 'hi there!');
  assert.equal((frame2[1]?.blocks[0] as { text?: string })?.text, 'hi there!?');
});

test('LogBuffer circular buffer preserves order and backward limit queries across overflow', () => {
  const buf = new LogBuffer(4);
  for (let i = 1; i <= 10; i += 1) {
    buf.push({
      source: i % 2 === 0 ? 'core' : 'web',
      level: i % 3 === 0 ? 'warn' : 'info',
      message: `entry-${i}`,
      ts: i * 100,
    });
  }
  const all = buf.list();
  assert.deepEqual(
    all.map((e) => e.message),
    ['entry-7', 'entry-8', 'entry-9', 'entry-10'],
  );
  const limited = buf.list({ afterId: 7, limit: 2 });
  assert.deepEqual(
    limited.map((e) => e.message),
    ['entry-9', 'entry-10'],
  );
});

test('markdown lexer preserves fenced code and link reference definitions while chunking cleanly', () => {
  const lexer = createMarkedLexer();
  const docWithFenceAndRef = [
    '# Heading',
    '',
    '```ts',
    'const a = 1;',
    '',
    'const b = 2;',
    '```',
    '',
    'See [Docs][ref-1] for details.',
    '',
    ...Array.from({ length: 20 }, (_, i) => `Paragraph ${i} padding text to exceed split threshold cleanly.`),
    '',
    '[ref-1]: https://example.com/docs',
  ].join('\n');

  const tokens = lexer.lex(docWithFenceAndRef);
  const codeTokens = tokens.filter((t) => t.type === 'code');
  assert.equal(codeTokens.length, 1);
  assert.ok(codeTokens[0] && 'text' in codeTokens[0] && codeTokens[0].text.includes('const b = 2;'));
  const serialized = JSON.stringify(tokens);
  assert.match(serialized, /example\.com\/docs/);
});

test('ServerHookPipeline.has reports empty state without allocating sorted chains', async () => {
  const hooks = createServerHookPipeline();
  assert.equal(hooks.has?.('events.onPublish'), false);
  const payload = { value: 42 };
  assert.strictEqual(await hooks.run('events.onPublish', payload), payload);

  const off = hooks.use('events.onPublish', async (p) => p, { id: 'p1' });
  assert.equal(hooks.has?.('events.onPublish'), true);
  off();
  assert.equal(hooks.has?.('events.onPublish'), false);
});

test('DisplayAdapter maintains pre-sorted priority order across dynamic register and unregister', () => {
  const order: string[] = [];
  const adapter = createDisplayAdapter([
    {
      id: 'low',
      pluginId: 'core',
      priority: 0,
      translate: (_input, next) => {
        order.push('low');
        return next();
      },
    },
  ]);
  const off = adapter.register({
    id: 'high',
    pluginId: 'plug',
    priority: 100,
    translate: (_input, next) => {
      order.push('high');
      return next();
    },
  });

  adapter.translate({
    id: 'x',
    domain: 'transcript.block',
    kind: 'text',
    surface: 'transcript',
    payload: {},
    context: { compact: false },
  });
  assert.deepEqual(order, ['high', 'low']);

  order.length = 0;
  off();
  adapter.translate({
    id: 'x',
    domain: 'transcript.block',
    kind: 'text',
    surface: 'transcript',
    payload: {},
    context: { compact: false },
  });
  assert.deepEqual(order, ['low']);
});
