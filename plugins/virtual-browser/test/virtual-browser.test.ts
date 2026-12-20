import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin, lintPluginUi } from '@dirijen/web-sdk/dev';
import { CdpClient, findBrowserExecutable } from '../src/cdp.ts';
import { onStart } from '../src/server.ts';
import {
  clampViewport,
  mapClientPoint,
  normalizeSettings,
  normalizeTargetUrl,
  pushHistory,
  validateNavigationUrl,
} from '../src/shared.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PLUGIN_ROOT, '../..');
const API = '/api/plugins/virtual-browser';

interface StatusBody {
  state: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error: string | null;
}

interface FrameBody extends StatusBody {
  seq: number;
  dataBase64: string | null;
}

test('shared helpers: urls, blocked hosts, viewport, point mapping, history', () => {
  assert.equal(normalizeTargetUrl('localhost:5173'), 'http://localhost:5173/');
  assert.equal(normalizeTargetUrl('127.0.0.1:3000/app'), 'http://127.0.0.1:3000/app');
  assert.equal(normalizeTargetUrl('https://example.com/x?y=1'), 'https://example.com/x?y=1');
  assert.equal(normalizeTargetUrl('  example.com  '), 'http://example.com/');
  assert.equal(normalizeTargetUrl(''), null);
  assert.match(normalizeTargetUrl('vite react dashboard') ?? '', /^https:\/\/duckduckgo\.com\/\?q=vite%20react%20dashboard$/);

  assert.equal(validateNavigationUrl('file:///etc/passwd').ok, false);
  assert.equal(validateNavigationUrl('javascript:alert(1)').ok, false);
  assert.equal(validateNavigationUrl('data:text/html,hi').ok, false);
  assert.equal(validateNavigationUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateNavigationUrl('http://[::ffff:169.254.169.254]/latest/meta-data/').ok, false);
  assert.equal(validateNavigationUrl('http://[::ffff:a9fe:a9fe]/latest/meta-data/').ok, false);
  assert.equal(validateNavigationUrl('http://metadata.google.internal/').ok, false);
  assert.equal(validateNavigationUrl('http://user:pass@localhost:3000/').ok, false);
  assert.equal(validateNavigationUrl('http://localhost:3000/').ok, true);
  assert.equal(validateNavigationUrl('http://192.168.1.20:8080/').ok, true, 'private LAN dev hosts stay allowed');

  assert.deepEqual(clampViewport(10, 99999), { width: 320, height: 1600 });
  assert.deepEqual(clampViewport(Number.NaN, Number.NaN), { width: 1280, height: 800 });

  assert.deepEqual(
    mapClientPoint({ offsetX: 50, offsetY: 25, rectWidth: 100, rectHeight: 100, viewportWidth: 1280, viewportHeight: 800 }),
    { x: 640, y: 200 },
  );
  assert.deepEqual(
    mapClientPoint({ offsetX: 9999, offsetY: -5, rectWidth: 100, rectHeight: 100, viewportWidth: 1280, viewportHeight: 800 }),
    { x: 1279, y: 0 },
    'points clamp into the viewport',
  );

  assert.deepEqual(pushHistory(['b', 'a'], 'a'), ['a', 'b'], 'revisiting moves the entry to the front');
  assert.deepEqual(pushHistory(['a'], 'about:blank'), ['a']);
  assert.equal(pushHistory(Array.from({ length: 30 }, (_, i) => `u${i}`), 'new')[0], 'new');
  assert.equal(pushHistory(Array.from({ length: 30 }, (_, i) => `u${i}`), 'new').length, 24);

  const settings = normalizeSettings({ defaultUrl: 'file:///nope', viewportWidth: 99999, idleMinutes: -5 });
  assert.equal(settings.defaultUrl, 'http://localhost:3000/', 'invalid default URL falls back');
  assert.equal(settings.viewportWidth, 2560);
  assert.equal(settings.idleMinutes, 0);
});

test('virtual-browser passes the plugin UI lint and builds standalone artifacts', async () => {
  const lint = lintPluginUi({ root: PLUGIN_ROOT });
  assert.equal(lint.ok, true, JSON.stringify(lint.violations));
  const build = await buildPlugin({ root: PLUGIN_ROOT });
  assert.equal(build.ok, true, build.error);
  assert.deepEqual(build.files, ['server.js', 'client.js', 'styles.css']);
  const css = await readFile(join(PLUGIN_ROOT, 'dist/styles.css'), 'utf8');
  assert.match(css, /^@layer dirijen-plugins \{/);
  assert.ok(css.includes('virtual-browser-viewport'), 'standalone viewport styles compiled');
  assert.match(css, /@container workbench \(min-width:480px\)/, 'workbench toolbar container queries compiled');
  assert.match(css, /@container workbench \(min-width:540px\)/, 'browser direct-action container queries compiled');
});

async function startTargetPage(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    res.writeHead(200, { 'content-type': 'text/html' });
    if (pathname === '/second') {
      res.end(`<!doctype html><title>second-page</title><p>second</p>`);
      return;
    }
    res.end(`<!doctype html><title>hello-local</title><style>body{margin:0}</style>
<button id="inc" style="position:absolute;left:100px;top:100px;width:160px;height:44px" onclick="document.title='clicked'">inc</button>
<input id="t" style="position:absolute;left:100px;top:200px;width:220px;height:32px" onkeydown="if(event.key==='Enter')document.title=this.value+'!'" />`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function waitForTitle(
  base: string,
  want: string | readonly string[],
  timeoutMs = 25_000,
  requireFrame = false,
  expectedUrl?: string,
): Promise<FrameBody> {
  const wanted = typeof want === 'string' ? [want] : want;
  const deadline = Date.now() + timeoutMs;
  let last: FrameBody | null = null;
  while (Date.now() < deadline) {
    const res = await fetch(`${base}${API}/frame?after=0&timeout=250`);
    assert.equal(res.status, 200);
    last = (await res.json()) as FrameBody;
    const hasFrame = last.dataBase64 !== null && last.dataBase64 !== '';
    if (
      wanted.includes(last.title) &&
      last.loading === false &&
      (expectedUrl === undefined || last.url === expectedUrl) &&
      (!requireFrame || hasFrame)
    ) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail(
    `timed out waiting for title ${JSON.stringify(want)}${requireFrame ? ' and a frame' : ''} (last: ${JSON.stringify(last?.title)})`,
  );
}

test('virtual browser serves frames, forwards input, navigates history, and stops cleanly', async (t) => {
  const executable = findBrowserExecutable();
  if (executable === null) {
    // No Chromium on this machine: unit/build coverage above still applies,
    // and the plugin's own error state explains the fix to the user.
    console.log('skipping live-browser integration: no Chromium executable found');
    return;
  }

  // GitHub-hosted runners restrict unprivileged user namespaces, so Chromium's
  // sandbox cannot start there. The web e2e harness also launches with
  // --no-sandbox; opt in explicitly for this trusted local test page.
  const previousNoSandbox = process.env['DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX'];
  process.env['DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX'] = '1';
  t.after(() => {
    if (previousNoSandbox === undefined) delete process.env['DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX'];
    else process.env['DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX'] = previousNoSandbox;
  });

  const target = await startTargetPage();
  t.after(async () => {
    await target.close();
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-virtual-browser-'));
  t.after(async () => {
    await rm(stateDir, { recursive: true, force: true });
  });

  const { startServer } = await import(resolve(REPO_ROOT, 'packages/web/server.ts'));
  const { demoSpec } = await import(resolve(REPO_ROOT, 'packages/web/test/fixtures/spec.ts'));
  const server = await startServer({
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
    pluginSources: [{ type: 'workspace', dir: join(REPO_ROOT, 'plugins') }],
  });
  t.after(async () => {
    await fetch(`${server.url}${API}/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(
      () => undefined,
    );
    await server.close();
  });

  const post = async (path: string, body: unknown = {}): Promise<{ status: number; body: StatusBody }> => {
    const res = await fetch(`${server.url}${API}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as StatusBody };
  };

  const before = await (await fetch(`${server.url}${API}/status`)).json();
  assert.equal(before.state, 'stopped', 'browser is cold until opened');

  const blocked = await post('/navigate', { url: 'file:///etc/passwd' });
  assert.equal(blocked.status, 400, 'non-http(s) navigation refused before launch');

  const opened = await post('/open', { url: target.url, viewportWidth: 1280, viewportHeight: 800 });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.state, 'running');
  assert.ok(opened.body.url.startsWith(target.url));

  // The title can settle from Page.loadEventFired just before the first
  // screencast frame is delivered, especially on a busy CI runner. Wait for
  // both before inspecting the JPEG payload.
  const settled = await waitForTitle(server.url, 'hello-local', 25_000, true);
  assert.ok(settled.dataBase64 !== null && settled.dataBase64 !== '', 'a screencast frame arrived');
  const jpeg = Buffer.from(settled.dataBase64 ?? '', 'base64');
  assert.equal(jpeg[0], 0xff, 'frame is JPEG (SOI)');
  assert.equal(jpeg[1], 0xd8, 'frame is JPEG (SOI)');

  // Lossless PNG screenshot for annotation, with source metadata.
  const screenshotRes = await fetch(`${server.url}${API}/screenshot`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(screenshotRes.status, 200);
  const screenshot = (await screenshotRes.json()) as {
    pngBase64: string;
    width: number;
    height: number;
    url: string;
    title: string;
    capturedAt: number;
  };
  const png = Buffer.from(screenshot.pngBase64, 'base64');
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(screenshot.width, 1280);
  assert.equal(screenshot.height, 800);
  assert.ok(screenshot.url.startsWith(target.url));
  assert.equal(screenshot.title, 'hello-local');
  assert.ok(screenshot.capturedAt > 0);

  // Mouse: click the button (known geometry in the 1280x800 viewport).
  await post('/input', { type: 'mouse', action: 'down', x: 180, y: 122, button: 'left', clickCount: 1 });
  await post('/input', { type: 'mouse', action: 'up', x: 180, y: 122, button: 'left', clickCount: 1 });
  await waitForTitle(server.url, 'clicked');

  // Keyboard: focus the input, type "hi", Enter stamps the title.
  await post('/input', { type: 'mouse', action: 'down', x: 150, y: 216, button: 'left', clickCount: 1 });
  await post('/input', { type: 'mouse', action: 'up', x: 150, y: 216, button: 'left', clickCount: 1 });
  await post('/input', { type: 'key', key: 'h' });
  await post('/input', { type: 'key', key: 'i' });
  await post('/input', { type: 'key', key: 'Enter' });
  await waitForTitle(server.url, 'hi!');

  // History: forward navigation then back.
  const second = await post('/navigate', { url: `${target.url}second` });
  assert.equal(second.status, 200);
  await waitForTitle(server.url, 'second-page');
  const back = await post('/back');
  assert.equal(back.status, 200);
  assert.equal(back.body.url, target.url, 'back returns to the first page');
  assert.equal(back.body.canGoForward, true, 'forward becomes available after going back');
  // Back/forward cache can restore the first page with the script-mutated title
  // ('hi!'), while a fresh load has 'hello-local'; both mean history navigated.
  await waitForTitle(server.url, ['hello-local', 'hi!'], 25_000, false, target.url);

  const stopped = await post('/stop');
  assert.equal(stopped.body.state, 'stopped');
  const frameAfterStop = await (await fetch(`${server.url}${API}/frame?after=0&timeout=100`)).json();
  assert.equal(frameAfterStop.dataBase64, null, 'no frames after stop');
  assert.equal(frameAfterStop.state, 'stopped');
}, 180_000);

test('routes return 409 CONFLICT for reload/back/forward when stopped', async () => {
  let mounted: { request: (path: string, init?: RequestInit) => Promise<Response> } | undefined;
  onStart({
    scopedDb: { settings: () => undefined },
    routes: {
      mount(_prefix: string, app: { request: (path: string, init?: RequestInit) => Promise<Response> }) {
        mounted = app;
      },
    },
  } as never);
  assert.ok(mounted, 'onStart mounts Hono routes');
  for (const path of ['/reload', '/back', '/forward', '/screenshot']) {
    const res = await mounted.request(path, { method: 'POST' });
    assert.equal(res.status, 409, `${path} should return 409 when stopped`);
  }
});

test('CdpClient rejects pending calls promptly when the websocket closes', async () => {
  const listeners = new Map<string, Array<(event?: unknown) => void>>();
  const fakeSocket = {
    addEventListener(type: string, fn: (event?: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    send() {},
    close() {},
  } as unknown as WebSocket;

  const client = new CdpClient(fakeSocket);
  client.attach();
  const pending = client.send('Page.reload');
  for (const fn of listeners.get('close') ?? []) fn();
  await assert.rejects(pending, /CDP websocket closed/);
});
