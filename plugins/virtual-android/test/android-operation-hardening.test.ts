import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VirtualAndroidSession } from '../src/android-session.ts';
import { SCRCPY_H264_CODEC_ID } from '../src/scrcpy-protocol.ts';
import { normalizeSettings } from '../src/shared.ts';
import { createFakeHost, FakeChildProcess, FakeNetworkSocket, type FakeHost } from './fake-host.ts';

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function deviceMetadata(): Uint8Array {
  const name = new Uint8Array(64);
  name.set(new TextEncoder().encode('Synthetic Android'), 0);
  const header = new Uint8Array(16);
  const view = new DataView(header.buffer);
  view.setUint32(0, SCRCPY_H264_CODEC_ID, false);
  view.setUint32(4, 0x80000000, false);
  view.setUint32(8, 360, false);
  view.setUint32(12, 640, false);
  return concatBytes(name, header);
}

interface LifecycleHost {
  readonly host: FakeHost;
  readonly controls: FakeNetworkSocket[];
  readonly serverChildren: FakeChildProcess[];
}

function createLifecycleHost(options: { readonly connectServer?: boolean } = {}): LifecycleHost {
  const host = createFakeHost();
  const controls: FakeNetworkSocket[] = [];
  const serverChildren: FakeChildProcess[] = [];
  host.process.handler = (_command, args) => {
    const child = new FakeChildProcess();
    const operation = args[0] === '-s' ? args[2] : args[0];
    if (operation === 'shell' && args.includes('app_process')) {
      serverChildren.push(child);
      if (options.connectServer !== false) {
        queueMicrotask(() => {
          const listener = host.net.listeners.at(-1);
          assert.ok(listener, 'scrcpy listener exists before the server connects');
          const video = new FakeNetworkSocket();
          const control = new FakeNetworkSocket();
          controls.push(control);
          listener.connect(video);
          listener.connect(control);
          video.pushData(deviceMetadata());
        });
      }
      return child;
    }
    queueMicrotask(() => child.emitExit(0));
    return child;
  };
  return { host, controls, serverChildren };
}

const settings = normalizeSettings({
  adbPath: '/synthetic/adb',
  scrcpyServerPath: '/synthetic/scrcpy-server',
  scrcpyServerVersion: '4.0',
});

function startDevice(session: VirtualAndroidSession, serial: string): Promise<ReturnType<VirtualAndroidSession['getStatus']>> {
  return session.start(
    settings,
    { serial, state: 'device', model: 'Synthetic Android', androidVersion: '15' },
    '/synthetic/adb',
    '/synthetic/scrcpy-server',
  );
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

test('stop invalidates an in-flight start without publishing a stale error or device', async () => {
  const fixture = createLifecycleHost();
  const session = new VirtualAndroidSession(fixture.host);
  const starting = startDevice(session, 'device-old');
  const stopped = await session.stop();
  await starting.catch(() => undefined);
  assert.equal(stopped.state, 'stopped');
  assert.equal(session.getStatus().state, 'stopped');
  assert.equal(session.getStatus().serial, null);
  assert.equal(session.getStatus().error, null, 'the newer stop owns the final status');
  assert.equal(fixture.serverChildren.length, 0, 'the obsolete start never launches a replacement resource');
});

test('stop interrupts a pending startup socket wait without a fake-clock advance', async () => {
  const fixture = createLifecycleHost({ connectServer: false });
  const session = new VirtualAndroidSession(fixture.host);
  const starting = startDevice(session, 'device-pending');
  for (let attempt = 0; attempt < 12 && fixture.serverChildren.length === 0; attempt += 1) {
    await flushMicrotasks();
  }
  assert.equal(fixture.serverChildren.length, 1, 'startup is waiting for its video socket');
  const stopped = await session.stop();
  await starting;
  assert.equal(stopped.state, 'stopped');
  assert.equal(session.getStatus().state, 'stopped');
  assert.equal(session.getStatus().error, null);
});

test('a tap from a stopped generation cannot finish on the replacement device input socket', async () => {
  const fixture = createLifecycleHost();
  const session = new VirtualAndroidSession(fixture.host);
  try {
    await startDevice(session, 'device-old');
    assert.equal(fixture.controls.length, 1);
    const oldControl = fixture.controls[0];
    assert.ok(oldControl);

    const staleTap = session.applyInput({ type: 'tap', x: 20, y: 30 });
    await flushMicrotasks();
    assert.equal(oldControl.writes.length, 1, 'tap down was emitted by the old generation');

    await session.stop();
    await startDevice(session, 'device-new');
    const newControl = fixture.controls[1];
    assert.ok(newControl, 'replacement session has its own control socket');
    assert.equal(session.getStatus().serial, 'device-new');

    fixture.host.scheduler.advance(16);
    await staleTap.catch(() => undefined);
    assert.equal(newControl.writes.length, 0, 'stale tap up never crosses the device generation');
    await assert.rejects(staleTap, /not running|aborted|closed|superseded/i);
  } finally {
    await session.stop();
  }
});
