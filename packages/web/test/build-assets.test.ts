/**
 * Regression guards for the staged-asset build pipeline (`build.mjs`):
 *
 * 1. `measurePublicRawBytes` excludes `.br`/`.gz` siblings, and `public/`
 *    stays under the 5 MB raw budget with no `file-viewer/` tree.
 * 2. Chunks/WASM assets (including >2 MB) get `.br`/`.gz` siblings;
 *    `sw.js` and sub-512 B files do not.
 * 3. A smoke build (`--entry`/`--out`, as the test-suite spawns) must not
 *    clobber the repo benchmark artifact `.artifact/benchmarks/metafile-latest.json`.
 * 4. The service worker must never cache new navigation HTML before the
 *    versioned assets it references are cached (offline mixed-version shell).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

interface BuildHelpers {
  measurePublicRawBytes(dir: string): Promise<number>;
  precompressAssets(dir: string): Promise<number>;
}

const require = createRequire(import.meta.url);
const { measurePublicRawBytes, precompressAssets } = require('../build.mjs') as BuildHelpers;

const PACKAGE_DIR = join(import.meta.dirname, '..');

// --- 1. public/ footprint guard ----------------------------------------------

test('measurePublicRawBytes excludes .br/.gz siblings and built public/ stays <= 5 MB without file-viewer/', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-public-size-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'chunks'), { recursive: true });
  await writeFile(join(dir, 'app.js'), 'a'.repeat(1000));
  await writeFile(join(dir, 'app.js.br'), 'b'.repeat(400));
  await writeFile(join(dir, 'chunks/c1.js'), 'c'.repeat(2500));
  await writeFile(join(dir, 'chunks/c1.js.gz'), 'g'.repeat(900));

  assert.equal(await measurePublicRawBytes(dir), 3500);

  const livePublic = join(PACKAGE_DIR, 'public');
  if (existsSync(livePublic)) {
    assert.equal(existsSync(join(livePublic, 'file-viewer')), false, 'public/file-viewer must not exist');
    const totalRaw = await measurePublicRawBytes(livePublic);
    assert.ok(
      totalRaw <= 5 * 1024 * 1024,
      `public/ raw footprint (${(totalRaw / (1024 * 1024)).toFixed(2)} MB) must be <= 5.00 MB`,
    );
  }
});

// --- 2. precompression coverage ----------------------------------------------

test('precompression covers chunks JS/WASM (incl. >2 MB) but skips sw.js and tiny files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-precompress-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'chunks'), { recursive: true });
  await writeFile(join(dir, 'chunks/pdf.worker.mjs'), 'j'.repeat(6000));
  await writeFile(join(dir, 'chunks/large.wasm'), Buffer.alloc(3 * 1024 * 1024, 0x5a));
  await writeFile(join(dir, 'chunks/tiny.js'), 'tiny');
  await writeFile(join(dir, 'sw.js'), 's'.repeat(6000));

  const count = await precompressAssets(dir);

  assert.equal(count, 2, 'only the non-tiny chunk JS and WASM are precompressed');
  assert.ok(existsSync(join(dir, 'chunks/pdf.worker.mjs.br')));
  assert.ok(existsSync(join(dir, 'chunks/pdf.worker.mjs.gz')));
  assert.ok(existsSync(join(dir, 'chunks/large.wasm.br')), '>2 MB asset gets a sibling');
  assert.ok(existsSync(join(dir, 'chunks/large.wasm.gz')));
  assert.equal(existsSync(join(dir, 'sw.js.br')), false, 'the service worker itself is never precompressed');
  assert.equal(existsSync(join(dir, 'chunks/tiny.js.br')), false, 'sub-512 B files are skipped');
});

// --- 3. metafile artifact gating ----------------------------------------------

test('smoke build (--entry/--out) does not clobber the repo metafile artifact', async (t) => {
  const metafilePath = join(PACKAGE_DIR, '..', '..', '.artifact', 'benchmarks', 'metafile-latest.json');
  const before = existsSync(metafilePath) ? await readFile(metafilePath, 'utf8') : null;

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-metafile-smoke-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = join(dir, 'entry.mjs');
  const out = join(dir, 'public');
  await mkdir(out, { recursive: true });
  await writeFile(entry, 'export const marker = 41 + 1;\n');
  await writeFile(join(out, 'app.js'), 'OLD');

  const result = spawnSync('bun', ['build.mjs', '--entry', entry, '--out', out], {
    cwd: PACKAGE_DIR,
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(result.status, 0, `smoke build failed:\n${result.stdout}\n${result.stderr}`);
  assert.notEqual(await readFile(join(out, 'app.js'), 'utf8'), 'OLD', 'the smoke build actually ran');

  const after = existsSync(metafilePath) ? await readFile(metafilePath, 'utf8') : null;
  assert.equal(after, before, 'repo metafile artifact is untouched by smoke builds');
});

// --- 4. service-worker shell atomicity ----------------------------------------

const SW_ORIGIN = 'http://example.test';
const SW_VERSION = 'testversion000001';
const SW_CACHE_NAME = `dirijen-shell-${SW_VERSION}`;

class TestRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === 'string' && input.startsWith('/') ? `${SW_ORIGIN}${input}` : input, init);
  }
}

type CacheKey = string | { readonly url: string };

class FakeCache {
  readonly store = new Map<string, Response>();

  keyOf(key: CacheKey): string {
    return new URL(typeof key === 'string' ? key : key.url, SW_ORIGIN).href;
  }

  async match(key: CacheKey): Promise<Response | undefined> {
    return this.store.get(this.keyOf(key))?.clone();
  }

  async put(key: CacheKey, response: Response): Promise<void> {
    this.store.set(this.keyOf(key), response.clone());
  }

  async delete(key: CacheKey): Promise<boolean> {
    return this.store.delete(this.keyOf(key));
  }

  async keys(): Promise<{ url: string }[]> {
    return [...this.store.keys()].map((url) => ({ url }));
  }
}

class FakeCacheStorage {
  readonly byName = new Map<string, FakeCache>();

  async open(name: string): Promise<FakeCache> {
    let cache = this.byName.get(name);
    if (cache === undefined) {
      cache = new FakeCache();
      this.byName.set(name, cache);
    }
    return cache;
  }

  async keys(): Promise<string[]> {
    return [...this.byName.keys()];
  }

  async delete(name: string): Promise<boolean> {
    return this.byName.delete(name);
  }
}

interface SwFetchEvent {
  readonly request: {
    readonly method: string;
    readonly mode: string;
    readonly url: string;
    readonly headers: Headers;
  };
  respondWith(promise: Promise<Response>): void;
}

type AssetBehavior = 'ok' | 'offline' | 'missing-one';

interface SwHarness {
  seed(path: string, body: string): Promise<void>;
  cachedText(path: string): Promise<string | undefined>;
  setAssetBehavior(behavior: AssetBehavior): void;
  navigate(): Promise<Response>;
}

const htmlV1 = `<!doctype html><html><head><link href='/globals.css?v=old0000000000' rel='stylesheet'></head><body><div id="root"></div><script src="/theme-init.js?v=old0000000000"></script><script src='/app.js?v=old0000000000'></script></body></html>`;
const htmlV2 = `<!doctype html><html><head><link href="/globals.css?v=new1111111111" rel="stylesheet"></head><body><div id="root"></div><script src='/theme-init.js?v=new1111111111'></script><script src = "/app.js?v=new1111111111"></script></body></html>`;

async function flushBackground(): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), 0);
    });
  }
}

async function loadSwHarness(): Promise<SwHarness> {
  const template = await readFile(join(PACKAGE_DIR, 'src/client/pwa/sw.js'), 'utf8');
  const source = template
    .replaceAll('__DIRIJEN_BUILD_VERSION__', SW_VERSION)
    .replaceAll(
      '__DIRIJEN_PRECACHE__',
      JSON.stringify([
        '/index.html',
        '/app.js?v=old0000000000',
        '/globals.css?v=old0000000000',
        '/theme-init.js?v=old0000000000',
      ]),
    );

  const storage = new FakeCacheStorage();
  const state: { behavior: AssetBehavior } = { behavior: 'ok' };
  const listeners = new Map<string, (event: SwFetchEvent) => void>();

  const fetchMock = async (input: unknown): Promise<Response> => {
    const raw =
      typeof input === 'string' ? input : ((input as { url?: unknown } | null)?.url as string | undefined);
    assert.ok(typeof raw === 'string', 'fetch mock received a URL-bearing request');
    const url = new URL(raw, SW_ORIGIN);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(htmlV2, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (url.pathname === '/app.js' || url.pathname === '/globals.css' || url.pathname === '/theme-init.js') {
      if (state.behavior === 'offline') throw new TypeError('Failed to fetch');
      if (state.behavior === 'missing-one' && url.pathname === '/globals.css') {
        return new Response('missing', { status: 404 });
      }
      return new Response(`asset:${url.pathname}${url.search}`, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const selfMock = {
    location: { origin: SW_ORIGIN },
    addEventListener: (type: string, fn: (event: SwFetchEvent) => void) => {
      listeners.set(type, fn);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };

  const context = createContext({
    self: selfMock,
    caches: storage,
    fetch: fetchMock,
    Request: TestRequest,
    Response: globalThis.Response,
    URL: globalThis.URL,
    console,
  });
  runInContext(source, context, { filename: 'sw.js' });

  const fetchHandler = listeners.get('fetch');
  assert.ok(fetchHandler !== undefined, 'worker registers a fetch handler');

  return {
    async seed(path, body) {
      const cache = await storage.open(SW_CACHE_NAME);
      await cache.put(path, new Response(body, { status: 200 }));
    },
    async cachedText(path) {
      const cache = await storage.open(SW_CACHE_NAME);
      const hit = await cache.match(path);
      return hit === undefined ? undefined : await hit.text();
    },
    setAssetBehavior(behavior) {
      state.behavior = behavior;
    },
    async navigate() {
      let promised: Promise<Response> | undefined;
      const event: SwFetchEvent = {
        request: {
          method: 'GET',
          mode: 'navigate',
          url: `${SW_ORIGIN}/`,
          headers: new Headers(),
        },
        respondWith(promise) {
          promised = promise;
        },
      };
      fetchHandler(event);
      assert.ok(promised !== undefined, 'fetch handler responds to navigations');
      return promised;
    },
  };
}

test('service worker caches new HTML only after its versioned assets are cached', async () => {
  const sw = await loadSwHarness();
  await sw.seed('/index.html', htmlV1);
  await sw.seed('/app.js?v=old0000000000', 'asset:/app.js?v=old0000000000');

  // Warm SWR: stale HTML paints immediately while revalidation runs behind.
  sw.setAssetBehavior('offline');
  const stale = await sw.navigate();
  assert.match(await stale.text(), /old0000000000/, 'warm navigation serves the cached shell');
  await flushBackground();
  assert.match((await sw.cachedText('/index.html')) ?? '', /old0000000000/);

  // Asset fetch fails (404): the new HTML must NOT replace the cached shell.
  sw.setAssetBehavior('missing-one');
  await sw.navigate();
  await flushBackground();
  const afterFailure = (await sw.cachedText('/index.html')) ?? '';
  assert.match(afterFailure, /old0000000000/, 'failed asset revalidation keeps the previous HTML');
  assert.doesNotMatch(afterFailure, /new1111111111/);

  // Assets revalidate fine: HTML is replaced only with its assets cached.
  sw.setAssetBehavior('ok');
  await sw.navigate();
  await flushBackground();
  assert.match((await sw.cachedText('/index.html')) ?? '', /new1111111111/, 'new HTML cached');
  assert.equal(await sw.cachedText('/app.js?v=new1111111111'), 'asset:/app.js?v=new1111111111');
  assert.equal(await sw.cachedText('/globals.css?v=new1111111111'), 'asset:/globals.css?v=new1111111111');
  assert.equal(await sw.cachedText('/theme-init.js?v=new1111111111'), 'asset:/theme-init.js?v=new1111111111');
});

test('service worker cold network-first load caches HTML only once its assets succeed', async () => {
  const sw = await loadSwHarness();

  sw.setAssetBehavior('offline');
  const cold = await sw.navigate();
  assert.match(await cold.text(), /new1111111111/, 'cold load returns the network HTML');
  await flushBackground();
  assert.equal(await sw.cachedText('/index.html'), undefined, 'no HTML cached while assets are unavailable');

  sw.setAssetBehavior('ok');
  await sw.navigate();
  await flushBackground();
  assert.match((await sw.cachedText('/index.html')) ?? '', /new1111111111/);
  assert.equal(await sw.cachedText('/app.js?v=new1111111111'), 'asset:/app.js?v=new1111111111');
});
