import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VirtualBrowserSession } from '../src/browser-session.ts';
import {
  createFakeHost,
  FakeChildProcess,
  FakeWebSocket,
  type FakeHost,
} from './fake-host.ts';

const DEVTOOLS_URL = 'ws://127.0.0.1:9222/devtools/page/fake';

function connectFakeCdp(socket: FakeWebSocket): void {
  socket.onSend = (message, ws) => {
    const id = message['id'];
    const method = message['method'];
    if (typeof id !== 'number') return;
    let result: Record<string, unknown> = {};
    if (method === 'Target.createTarget') result = { targetId: 'target-1' };
    else if (method === 'Target.attachToTarget') result = { sessionId: 'session-1' };
    else if (method === 'Runtime.evaluate') result = { result: { value: 'Fake Page' } };
    else if (method === 'Page.getNavigationHistory') {
      result = { currentIndex: 0, entries: [{ id: 1, url: 'http://localhost:3000/' }] };
    } else if (method === 'Page.captureScreenshot') {
      result = { data: 'iVBORw0KGgo=' };
    }
    ws.receiveMessage({ id, result });
  };
}

function createFakeBrowserHost(): FakeHost {
  const host = createFakeHost();
  host.fs.addDir('/usr/bin');
  host.fs.addFile('/usr/bin/chromium', 'binary', { executable: true });
  host.env.vars.set('PATH', '/usr/bin');
  host.process.handler = (command) => {
    const child = new FakeChildProcess();
    assert.equal(command, '/usr/bin/chromium');
    queueMicrotask(() => {
      child.emitStderr(`DevTools listening on ${DEVTOOLS_URL}\n`);
    });
    return child;
  };
  host.net.nextWebSocket = () => {
    const socket = new FakeWebSocket();
    connectFakeCdp(socket);
    return socket;
  };
  return host;
}

test('virtual browser session runs against fake process/fs/net/clock ports without Chromium', async () => {
  const host = createFakeBrowserHost();
  host.env.vars.set('DIRIJEN_VIRTUAL_BROWSER_NO_SANDBOX', '1');
  const session = new VirtualBrowserSession(host);

  const opened = await session.open({
    executablePath: '',
    url: 'http://localhost:3000/',
    viewportWidth: 800,
    viewportHeight: 600,
    idleMinutes: 5,
  });
  assert.equal(opened.state, 'running');
  assert.equal(opened.browserPath, '/usr/bin/chromium');
  assert.equal(opened.url, 'http://localhost:3000/');
  assert.equal(host.process.spawned.length, 1);
  const child = host.process.spawned[0]?.child;
  assert.ok(child);
  assert.ok(host.process.spawned[0]?.args.includes('--no-sandbox'), 'env override passed');
  assert.equal(host.net.connectedUrls.length, 1);
  assert.equal(host.net.connectedUrls[0], DEVTOOLS_URL);

  const socket = host.net.webSockets[0];
  assert.ok(socket);
  host.scheduler.now = 1_234;
  socket.receiveMessage({
    method: 'Page.screencastFrame',
    params: { data: 'ZnJhbWU=', metadata: { deviceWidth: 800, deviceHeight: 600 }, sessionId: 1 },
    sessionId: 'session-1',
  });
  const frame = await session.waitForFrame(0, 1_000);
  assert.equal(frame.dataBase64, 'ZnJhbWU=');
  assert.equal(frame.seq, 1);
  assert.equal(frame.frameWidth, 800);
  assert.equal(frame.frameHeight, 600);
  assert.equal(frame.capturedAt, 1_234);

  const waitPromise = session.waitForFrame(frame.seq, 100);
  host.scheduler.advance(100);
  const timedOut = await waitPromise;
  assert.equal(timedOut.dataBase64, null);
  assert.equal(timedOut.seq, frame.seq);

  const shot = await session.captureScreenshot();
  assert.equal(shot.pngBase64, 'iVBORw0KGgo=');
  assert.equal(shot.width, 800);
  assert.equal(shot.capturedAt, 1_334);

  await session.navigate('http://localhost:3000/second');
  await session.reload();
  await session.applyInput({ type: 'text', text: 'hello' });
  const statusAfterInput = session.getStatus();
  assert.equal(statusAfterInput.state, 'running');

  const stopped = await session.stop();
  assert.equal(stopped.state, 'stopped');
  assert.ok(child.killed.includes('SIGTERM'));
  assert.equal(socket.closed, true);
  assert.ok(host.fs.removed.length >= 1, 'temporary user-data dir removed');
  assert.equal(host.scheduler.pendingTimers, 0, 'idle and frame timers cancelled on stop');
  assert.equal(host.scheduler.pendingSleeps, 0);
  assert.equal(child.listenerCount, 0, 'process listeners cleaned up');
});

test('virtual browser reports missing executable without spawning a process', async () => {
  const host = createFakeHost();
  host.env.vars.set('PATH', '');
  const session = new VirtualBrowserSession(host);
  await assert.rejects(
    session.open({
      executablePath: '',
      url: 'http://localhost:3000/',
      viewportWidth: 800,
      viewportHeight: 600,
      idleMinutes: 5,
    }),
    /No Chromium-family browser was found/,
  );
  assert.equal(session.getStatus().state, 'error');
  assert.equal(host.process.spawned.length, 0);
});

test('two virtual-browser activations in one process have isolated sessions and dispose independently', async () => {
  const { onStart, onStop } = await import('../src/server.ts');
  const hostA = createFakeBrowserHost();
  const hostB = createFakeBrowserHost();
  let mountedA: { request: (path: string, init?: RequestInit) => Promise<Response> } | undefined;
  let mountedB: { request: (path: string, init?: RequestInit) => Promise<Response> } | undefined;
  const makeCtx = (
    host: FakeHost,
    setMounted: (app: { request: (path: string, init?: RequestInit) => Promise<Response> }) => void,
  ) =>
    ({
      scopedDb: { settings: () => ({}) },
      host,
      routes: {
        mount(_prefix: string, app: { request: (path: string, init?: RequestInit) => Promise<Response> }) {
          setMounted(app);
        },
      },
      log: { info: () => {}, error: () => {} },
    }) as never;
  const ctxA = makeCtx(hostA, (app) => {
    mountedA = app;
  });
  const ctxB = makeCtx(hostB, (app) => {
    mountedB = app;
  });

  await onStart(ctxA);
  await onStart(ctxB);
  assert.ok(mountedA && mountedB);

  const openA = await mountedA.request('/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'http://localhost:3000/' }),
  });
  assert.equal(openA.status, 200);
  assert.equal((await openA.json()).state, 'running');

  const statusB = await (await mountedB.request('/status')).json();
  assert.equal(statusB.state, 'stopped', 'activation B did not inherit activation A session');
  const openB = await mountedB.request('/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'http://localhost:3000/other' }),
  });
  assert.equal(openB.status, 200);
  assert.equal(hostA.process.spawned.length, 1);
  assert.equal(hostB.process.spawned.length, 1);

  await onStop(ctxA);
  const afterStopA = await (await mountedA.request('/status')).json();
  assert.equal(afterStopA.state, 'stopped');
  const statusBStillRunning = await (await mountedB.request('/status')).json();
  assert.equal(statusBStillRunning.state, 'running');
  assert.ok(hostA.process.spawned[0]?.child.killed.includes('SIGTERM'));
  assert.equal(hostB.process.spawned[0]?.child.killed.length, 0);

  await onStop(ctxB);
  assert.equal(hostB.process.spawned[0]?.child.killed.length, 1);
});
