import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VirtualBrowserSession } from '../src/browser-session.ts';
import { createFakeHost, FakeChildProcess, FakeWebSocket, type FakeHost } from './fake-host.ts';

const DEVTOOLS_URL = 'ws://127.0.0.1:9222/devtools/page/synthetic';

interface BrowserFixture {
  readonly host: FakeHost;
  readonly socket: () => FakeWebSocket;
  readonly child: () => FakeChildProcess;
}

function createBrowserFixture(options: { readonly manualKill?: boolean } = {}): BrowserFixture {
  const host = createFakeHost();
  host.fs.addDir('/usr/bin');
  host.fs.addFile('/usr/bin/chromium', 'synthetic-browser', { executable: true });
  host.env.vars.set('PATH', '/usr/bin');
  let child: FakeChildProcess | null = null;
  let socket: FakeWebSocket | null = null;
  host.process.handler = () => {
    child = options.manualKill === true ? new ManualChildProcess() : new FakeChildProcess();
    queueMicrotask(() => child?.emitStderr(`DevTools listening on ${DEVTOOLS_URL}\n`));
    return child;
  };
  host.net.nextWebSocket = () => {
    socket = new FakeWebSocket();
    socket.onSend = (message, ws) => {
      const id = message['id'];
      if (typeof id !== 'number') return;
      const method = message['method'];
      let result: Record<string, unknown> = {};
      if (method === 'Target.createTarget') result = { targetId: 'target-main' };
      else if (method === 'Target.attachToTarget') result = { sessionId: 'session-main' };
      else if (method === 'Runtime.evaluate') result = { result: { value: 'Synthetic page' } };
      else if (method === 'Page.getNavigationHistory') {
        result = { currentIndex: 0, entries: [{ id: 1, url: 'http://localhost:3000/' }] };
      }
      ws.receiveMessage({ id, result });
    };
    return socket;
  };
  return {
    host,
    socket: () => {
      assert.ok(socket, 'browser websocket exists');
      return socket;
    },
    child: () => {
      assert.ok(child, 'browser child exists');
      return child;
    },
  };
}

class ManualChildProcess extends FakeChildProcess {
  override kill(signal = 'SIGTERM'): void {
    this.killed.push(signal);
  }
}

async function openSyntheticBrowser(session: VirtualBrowserSession): Promise<void> {
  await session.open({
    executablePath: '',
    url: 'http://localhost:3000/',
    viewportWidth: 800,
    viewportHeight: 600,
    idleMinutes: 5,
  });
}

function emitPageEvent(socket: FakeWebSocket, method: string, params: Record<string, unknown>): void {
  socket.receiveMessage({ method, params, sessionId: 'session-main' });
}

function sentCdpCalls(socket: FakeWebSocket): Array<Record<string, unknown>> {
  return socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

test('subframe document failures cannot clear main-frame loading or publish a page error', async () => {
  const fixture = createBrowserFixture();
  const session = new VirtualBrowserSession(fixture.host);
  try {
    await openSyntheticBrowser(session);
    const socket = fixture.socket();
    emitPageEvent(socket, 'Page.frameNavigated', {
      frame: { id: 'frame-main', url: 'http://localhost:3000/' },
    });
    emitPageEvent(socket, 'Page.frameNavigated', {
      frame: { id: 'frame-child', parentId: 'frame-main', url: 'https://example.com/child' },
    });
    emitPageEvent(socket, 'Network.requestWillBeSent', {
      requestId: 'child-document',
      frameId: 'frame-child',
      type: 'Document',
      request: { url: 'https://example.com/child' },
    });
    emitPageEvent(socket, 'Network.loadingFailed', {
      requestId: 'child-document',
      errorText: 'synthetic child failure',
    });
    assert.equal(session.getStatus().loading, true, 'main frame is still loading');
    assert.equal(session.getStatus().error, null, 'subframe error is not presented as the main page error');
  } finally {
    await session.stop();
  }
});

test('document redirects enforce the existing metadata deny policy without blocking trusted host scope', async () => {
  const fixture = createBrowserFixture();
  const session = new VirtualBrowserSession(fixture.host);
  try {
    await openSyntheticBrowser(session);
    const socket = fixture.socket();
    const pause = (requestId: string, url: string, resourceType = 'Document'): void => {
      emitPageEvent(socket, 'Fetch.requestPaused', {
        requestId,
        resourceType,
        request: { url },
        responseStatusCode: 302,
      });
    };

    pause('blocked-redirect', 'http://169.254.169.254/latest/meta-data/');
    pause('localhost-redirect', 'http://localhost:5173/');
    pause('lan-redirect', 'http://192.168.1.20:8080/');
    pause('external-redirect', 'https://example.com/next');
    await flushMicrotasks();
    const calls = sentCdpCalls(socket);
    const blocked = calls.find((call) => call['method'] === 'Fetch.failRequest');
    assert.equal(
      (blocked?.['params'] as { requestId?: string } | undefined)?.requestId,
      'blocked-redirect',
      'the existing cloud metadata policy applies to redirects before they load',
    );
    const continued = calls
      .filter((call) => call['method'] === 'Fetch.continueRequest')
      .map((call) => (call['params'] as { requestId?: string }).requestId);
    assert.ok(continued.includes('localhost-redirect'), 'localhost remains intentionally allowed');
    assert.ok(continued.includes('lan-redirect'), 'private LAN development hosts remain intentionally allowed');
    assert.ok(continued.includes('external-redirect'), 'ordinary external HTTPS remains intentionally allowed');
  } finally {
    await session.stop();
  }
});

test('frame wait timeout releases its abort listener and cancels its timer', async () => {
  const fixture = createBrowserFixture();
  const session = new VirtualBrowserSession(fixture.host);
  try {
    await openSyntheticBrowser(session);
    const controller = new AbortController();
    const signal = controller.signal;
    const originalRemove = signal.removeEventListener.bind(signal);
    let removals = 0;
    signal.removeEventListener = (...args: Parameters<AbortSignal['removeEventListener']>): void => {
      removals += 1;
      originalRemove(...args);
    };
    const waiting = session.waitForFrame(0, 100, signal);
    fixture.host.scheduler.advance(100);
    const result = await waiting;
    assert.equal(result.dataBase64, null);
    assert.equal(removals, 1, 'timeout detaches the same abort listener');
    assert.equal(fixture.host.scheduler.pendingTimers > 0, true, 'only the session idle timer remains');
    controller.abort();
  } finally {
    await session.stop();
  }
});

test('stop awaits process exit before removing the owned browser profile', async () => {
  const fixture = createBrowserFixture({ manualKill: true });
  const session = new VirtualBrowserSession(fixture.host);
  await openSyntheticBrowser(session);
  const child = fixture.child();
  const stopping = session.stop();
  await flushMicrotasks();
  assert.equal(fixture.host.fs.removed.length, 0, 'profile is not removed while Chromium can still write to it');
  assert.equal(child.killed.includes('SIGTERM'), true);
  child.emitExit(0);
  await stopping;
  assert.equal(session.getStatus().state, 'stopped');
  assert.equal(fixture.host.fs.removed.length, 1, 'the exact owned profile is removed once after exit');
});
