import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listAndroidDevices, resolveAdbPath, resolveScrcpyServerPath, validateSelectedDevice } from '../src/adb.ts';
import { VirtualAndroidSession } from '../src/android-session.ts';
import { ANDROID_ENV_KEYS, ANDROID_TOOL_TABLES } from '../src/host-tools.ts';
import { SCRCPY_H264_CODEC_ID } from '../src/scrcpy-protocol.ts';
import {
  ANDROID_STREAM_KIND,
  AndroidStreamFrameParser,
  normalizeSettings,
  type AndroidInputEvent,
  VIRTUAL_ANDROID_SETTINGS_SPEC,
} from '../src/shared.ts';
import {
  createFakeHost,
  FakeChildProcess,
  FakeNetworkSocket,
  type FakeHost,
} from './fake-host.ts';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_BYTES = new Uint8Array(Buffer.from(PNG_BASE64, 'base64'));
const DEVICES_OUTPUT = `List of devices attached
emulator-5554 device product:sdk model:Pixel_8 device:emu transport_id:1
`;

function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function metaAndHeader(): Uint8Array {
  const meta = new Uint8Array(64);
  meta.set(new TextEncoder().encode('Fake Pixel'), 0);
  const header = new Uint8Array(16);
  const view = new DataView(header.buffer);
  view.setUint32(0, SCRCPY_H264_CODEC_ID, false);
  view.setUint32(4, 0x80000000, false);
  view.setUint32(8, 360, false);
  view.setUint32(12, 640, false);
  return concatBytes(meta, header);
}

function frameRecord(flag: bigint, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(12);
  const view = new DataView(header.buffer);
  view.setBigInt64(0, flag, false);
  view.setUint32(8, payload.length, false);
  return concatBytes(header, payload);
}

interface FakeAndroidHarness {
  readonly host: FakeHost;
  readonly serverChild: () => FakeChildProcess | null;
  readonly videoSocket: () => FakeNetworkSocket | null;
  readonly controlSocket: () => FakeNetworkSocket | null;
}

function createFakeAndroidHost(): FakeAndroidHarness {
  const host = createFakeHost();
  host.fs.addDir('/usr/bin');
  host.fs.addDir('/opt');
  host.fs.addFile('/usr/bin/adb', 'adb-binary', { executable: true });
  host.fs.addFile('/opt/scrcpy-server', 'The server version (4.0) does not match');
  host.env.vars.set('PATH', '/usr/bin');

  let serverChild: FakeChildProcess | null = null;
  let videoSocket: FakeNetworkSocket | null = null;
  let controlSocket: FakeNetworkSocket | null = null;

  host.process.handler = (_command, args) => {
    const child = new FakeChildProcess();
    const isSerial = args[0] === '-s';
    const opArgs = isSerial ? args.slice(2) : args;
    const op = opArgs[0] ?? '';
    if (op === 'devices') {
      queueMicrotask(() => {
        child.emitStdout(DEVICES_OUTPUT);
        child.emitExit(0);
      });
      return child;
    }
    if (op === 'push') {
      queueMicrotask(() => child.emitExit(0));
      return child;
    }
    if (op === 'reverse') {
      queueMicrotask(() => child.emitExit(0));
      return child;
    }
    if (op === 'exec-out' && opArgs.includes('screencap')) {
      queueMicrotask(() => {
        child.emitStdout(PNG_BYTES);
        child.emitExit(0);
      });
      return child;
    }
    if (op === 'shell') {
      if (opArgs.includes('getprop')) {
        const prop = opArgs[opArgs.length - 1] ?? '';
        const value = prop === 'ro.product.model' ? 'Fake Pixel' : '15';
        queueMicrotask(() => {
          child.emitStdout(`${value}\n`);
          child.emitExit(0);
        });
        return child;
      }
      if (opArgs.includes('wm')) {
        queueMicrotask(() => {
          child.emitStdout('Physical size: 1080x1920\n');
          child.emitExit(0);
        });
        return child;
      }
      if (opArgs.includes('dumpsys')) {
        queueMicrotask(() => {
          child.emitStdout(
            'mResumedActivity: ActivityRecord{x u0 com.example.app/.MainActivity t1}\n',
          );
          child.emitExit(0);
        });
        return child;
      }
      if (opArgs.includes('rm')) {
        queueMicrotask(() => child.emitExit(0));
        return child;
      }
      if (opArgs.includes('app_process')) {
        serverChild = child;
        queueMicrotask(() => {
          const listener = host.net.listeners[0];
          if (listener === undefined) return;
          videoSocket = new FakeNetworkSocket();
          controlSocket = new FakeNetworkSocket();
          listener.connect(videoSocket);
          listener.connect(controlSocket);
          videoSocket.pushData(metaAndHeader());
        });
        return child;
      }
    }
    queueMicrotask(() => child.emitExit(0));
    return child;
  };

  return {
    host,
    serverChild: () => serverChild,
    videoSocket: () => videoSocket,
    controlSocket: () => controlSocket,
  };
}

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('virtual android manifest settings schema matches typed spec', () => {
  const manifest = JSON.parse(
    readFileSync(join(PLUGIN_ROOT, 'dirijen.plugin.json'), 'utf8'),
  ) as { settingsSchema: { properties: Record<string, Record<string, unknown>> } };
  assert.deepEqual(
    Object.keys(manifest.settingsSchema.properties).sort(),
    Object.keys(VIRTUAL_ANDROID_SETTINGS_SPEC).sort(),
  );
  for (const [key, spec] of Object.entries(VIRTUAL_ANDROID_SETTINGS_SPEC)) {
    const property = manifest.settingsSchema.properties[key];
    assert.equal(property?.['type'], spec.type);
    assert.equal(property?.['default'], spec.default);
    if (spec.type === 'number') {
      assert.equal(property?.['minimum'], spec.minimum);
      assert.equal(property?.['maximum'], spec.maximum);
    }
  }
});

test('android tool locator honors env overrides, SDK homes, and OS candidate tables', async () => {
  const host = createFakeHost();
  host.env.vars.set('PATH', '');
  host.fs.addFile('/sdk/platform-tools/adb', 'adb', { executable: true });
  host.env.vars.set('ANDROID_HOME', '/sdk');
  assert.equal(await resolveAdbPath(host, 'adb'), '/sdk/platform-tools/adb');

  const overrideHost = createFakeHost();
  overrideHost.env.vars.set('PATH', '');
  overrideHost.env.vars.set(ANDROID_ENV_KEYS.adb, '/custom/adb');
  overrideHost.fs.addFile('/custom/adb', 'adb', { executable: true });
  assert.equal(await resolveAdbPath(overrideHost, 'adb'), '/custom/adb');

  const macHost = createFakeHost();
  macHost.env.platform = 'darwin';
  macHost.env.vars.set('PATH', '');
  macHost.fs.addFile('/opt/homebrew/share/scrcpy/scrcpy-server', 'server', { readable: true });
  assert.equal(await resolveScrcpyServerPath(macHost, ''), '/opt/homebrew/share/scrcpy/scrcpy-server');
  assert.ok(ANDROID_TOOL_TABLES.scrcpyFixedPaths['linux']?.includes('/usr/share/scrcpy/scrcpy-server'));
  assert.ok(ANDROID_TOOL_TABLES.scrcpyFixedPaths['win32']?.some((path) => path.endsWith('scrcpy-server')));
});

test('virtual android session runs against fake process/fs/net/clock ports without adb or scrcpy', async () => {
  const harness = createFakeAndroidHost();
  const { host } = harness;
  const settings = normalizeSettings({
    adbPath: 'adb',
    scrcpyServerPath: '/opt/scrcpy-server',
    scrcpyServerVersion: '4.0',
    maxSize: 720,
  });

  const discovery = await listAndroidDevices(host, settings);
  assert.equal(discovery.adbAvailable, true);
  assert.equal(discovery.scrcpyServerAvailable, true);
  assert.equal(discovery.devices[0]?.serial, 'emulator-5554');
  assert.equal(discovery.devices[0]?.model, 'Pixel 8');

  const validated = await validateSelectedDevice(host, settings, 'emulator-5554');
  assert.equal(validated.adbPath, '/usr/bin/adb');
  assert.equal(validated.scrcpyServerPath, '/opt/scrcpy-server');
  assert.equal(validated.device.model, 'Fake Pixel');
  assert.equal(validated.device.androidVersion, '15');
  assert.deepEqual(validated.device.resolution, { width: 1080, height: 1920 });
  assert.equal(validated.device.packageName, 'com.example.app');

  const session = new VirtualAndroidSession(host);
  const status = await session.start(
    settings,
    validated.device,
    validated.adbPath,
    validated.scrcpyServerPath,
  );
  assert.equal(status.state, 'running');
  assert.equal(status.serial, 'emulator-5554');
  assert.equal(status.metadata?.deviceName, 'Fake Pixel');
  assert.equal(status.metadata?.width, 360);
  assert.equal(status.metadata?.height, 640);

  assert.equal(host.net.listeners.length, 1);
  assert.equal(host.net.listeners[0]?.port, 45_678);
  assert.ok(host.process.spawned.some((entry) => entry.args.includes('push')));
  assert.ok(host.process.spawned.some((entry) => entry.args.includes('reverse')));
  assert.ok(host.process.spawned.some((entry) => entry.args.includes('app_process')));
  assert.equal(host.randomByteLengths[0], 4);
  assert.ok(host.scheduler.pendingTimers >= 1, 'idle timer scheduled through injected scheduler');

  const stream = session.openStream('emulator-5554');
  const reader = stream.getReader();
  const parser = new AndroidStreamFrameParser();
  const seen: Array<{ kind: number; payload: Uint8Array }> = [];
  const first = await reader.read();
  assert.equal(first.done, false);
  for (const frame of parser.push(first.value ?? new Uint8Array())) {
    seen.push({ kind: frame.kind, payload: frame.payload });
  }
  const configPayload = new Uint8Array([0x67, 0x42]);
  const keyPayload = new Uint8Array([0x65, 0x88]);
  harness.videoSocket()?.pushData(
    concatBytes(
      frameRecord(1n << 62n, configPayload),
      frameRecord(1n << 61n, keyPayload),
    ),
  );
  for (let index = 0; index < 5 && !seen.some((frame) => frame.kind === ANDROID_STREAM_KIND.keyframe); index += 1) {
    const next = await reader.read();
    if (next.done) break;
    for (const frame of parser.push(next.value ?? new Uint8Array())) {
      seen.push({ kind: frame.kind, payload: frame.payload });
    }
  }
  await reader.cancel();
  assert.ok(seen.some((frame) => frame.kind === ANDROID_STREAM_KIND.metadata));
  assert.ok(seen.some((frame) => frame.kind === ANDROID_STREAM_KIND.keyframe));

  const touch: AndroidInputEvent = { type: 'touch', action: 'down', x: 10, y: 20, pointerId: -2 };
  await session.applyInput(touch);
  const control = harness.controlSocket();
  assert.ok(control);
  assert.ok(control.writes.some((bytes) => bytes.length === 32 && bytes[0] === 2));

  const tapPromise = session.applyInput({ type: 'tap', x: 100, y: 200 });
  await Promise.resolve();
  host.scheduler.advance(16);
  await tapPromise;
  assert.equal(host.scheduler.pendingSleeps, 0);
  assert.ok(control.writes.length >= 3);
  assert.equal(control.writes.at(-1)?.[1], 1, 'tap sends touch up after injected step delay');

  host.scheduler.now = 5_000;
  const shot = await session.captureScreenshot();
  assert.equal(shot.width, 1);
  assert.equal(shot.height, 1);
  assert.equal(shot.serial, 'emulator-5554');
  assert.equal(shot.model, 'Fake Pixel');
  assert.equal(shot.androidVersion, '15');
  assert.equal(shot.packageName, 'com.example.app');
  assert.equal(shot.capturedAt, 5_000);

  const stopped = await session.stop();
  assert.equal(stopped.state, 'stopped');
  assert.equal(host.net.listeners[0]?.closed, true);
  assert.ok(harness.videoSocket()?.destroyed);
  assert.ok(harness.controlSocket()?.destroyed);
  assert.ok(harness.serverChild()?.killed.includes('SIGTERM'));
  assert.ok(host.process.spawned.some((entry) => entry.args.includes('--remove')));
  assert.ok(host.process.spawned.some((entry) => entry.args.includes('rm')));
  assert.equal(host.scheduler.pendingTimers, 0, 'idle and accept timers cancelled on stop');
});

test('two virtual-android sessions use independent fake hosts and stop independently', async () => {
  const first = createFakeAndroidHost();
  const second = createFakeAndroidHost();
  const settings = normalizeSettings({
    adbPath: 'adb',
    scrcpyServerPath: '/opt/scrcpy-server',
    scrcpyServerVersion: '4.0',
  });
  const device = { serial: 'emulator-5554', state: 'device' as const, model: 'Pixel 8' };
  const sessionA = new VirtualAndroidSession(first.host);
  const sessionB = new VirtualAndroidSession(second.host);
  await sessionA.start(settings, device, '/usr/bin/adb', '/opt/scrcpy-server');
  await sessionB.start(settings, device, '/usr/bin/adb', '/opt/scrcpy-server');

  await sessionA.stop();
  assert.equal(sessionA.getStatus().state, 'stopped');
  assert.equal(sessionB.getStatus().state, 'running');
  assert.ok(first.serverChild()?.killed.includes('SIGTERM'));
  assert.equal(second.serverChild()?.killed.length, 0);
  assert.equal(first.host.net.listeners[0]?.closed, true);
  assert.equal(second.host.net.listeners[0]?.closed, false);

  await sessionB.stop();
  assert.equal(sessionB.getStatus().state, 'stopped');
  assert.ok(second.serverChild()?.killed.includes('SIGTERM'));
});
