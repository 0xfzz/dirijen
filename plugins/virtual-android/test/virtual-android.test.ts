import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPlugin, lintPluginUi } from '@dirijen/web-sdk/dev';
import {
  listAndroidDevices,
  parseAdbDevices,
  parseForegroundPackage,
  parseWmSize,
} from '../src/adb.ts';
import {
  deviceStatusTone,
  formatAndroidHeaderMeta,
  formatDeviceName,
  formatDeviceState,
} from '../src/android-view-helpers.ts';
import { VirtualAndroidSession } from '../src/android-session.ts';
import {
  detectScrcpyServerVersion,
  resolveScrcpyProtocol,
  SCRCPY_H264_CODEC_ID,
  androidKeycodeForName,
  androidMetastate,
} from '../src/scrcpy-protocol.ts';
import {
  ANDROID_STREAM_KIND,
  AndroidStreamFrameParser,
  encodeAndroidStreamFrame,
  normalizeSettings,
} from '../src/shared.ts';
import { createFakeHost } from './fake-host.ts';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PLUGIN_ROOT, '../..');
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('settings normalize clamps and adb output parses device states', () => {
  const settings = normalizeSettings({ maxSize: 99999, videoBitRate: 1, maxFps: 500, idleMinutes: -4 });
  assert.equal(settings.maxSize, 2560);
  assert.equal(settings.videoBitRate, 250_000);
  assert.equal(settings.maxFps, 120);
  assert.equal(settings.idleMinutes, 0);
  assert.equal(settings.stayAwake, true);
  assert.equal(settings.adbPath, 'adb');

  const devices = parseAdbDevices(`List of devices attached
emulator-5554 device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
SERIAL123 unauthorized usb:1-1 transport_id:2
OFFLINE1 offline transport_id:3
NOPERM no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html]
`);
  assert.equal(devices.length, 4);
  assert.deepEqual(devices[0], {
    serial: 'emulator-5554',
    state: 'device',
    model: 'sdk gphone64 x86 64',
    product: 'sdk_gphone64_x86_64',
    device: 'emu64xa',
    transportId: '1',
  });
  assert.equal(devices[1]?.state, 'unauthorized');
  assert.equal(devices[2]?.state, 'offline');
  assert.equal(devices[3]?.state, 'no permissions');
  assert.deepEqual(parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600'), {
    width: 720,
    height: 1600,
  });
  assert.deepEqual(parseWmSize('Physical size: 1080x2400'), { width: 1080, height: 2400 });
  assert.equal(
    parseForegroundPackage('mResumedActivity: ActivityRecord{abc u0 com.example.shop/.MainActivity t12}'),
    'com.example.shop',
  );

  assert.equal(formatDeviceName({ model: 'Pixel 8', serial: 'emulator-5554' }), 'Pixel 8');
  assert.equal(formatDeviceName({ model: '   ', serial: 'emulator-5554' }), 'emulator-5554');
  assert.equal(formatDeviceState('device'), 'Ready');
  assert.equal(formatDeviceState('unauthorized'), 'Unauthorized');
  assert.equal(formatDeviceState('offline'), 'Offline');
  assert.equal(formatDeviceState('no permissions'), 'No permission');
  assert.equal(deviceStatusTone('device'), 'success');
  assert.equal(deviceStatusTone('unauthorized'), 'warning');
  assert.equal(deviceStatusTone('offline'), 'neutral');
  assert.equal(
    formatAndroidHeaderMeta({ model: 'Pixel 8', serial: 'emulator-5554', androidVersion: '13' }),
    'Pixel 8 · Android 13',
  );
  assert.equal(
    formatAndroidHeaderMeta({ model: '', serial: 'emulator-5554', androidVersion: '' }),
    'emulator-5554',
  );
});

test('scrcpy protocol parses headers, encode control messages, and rejects unsupported majors', async () => {
  const fakeFs = createFakeHost().fs;
  fakeFs.addFile('/scrcpy-server', 'The server version (4.1) does not match the client (');
  assert.equal(await detectScrcpyServerVersion(fakeFs, '/scrcpy-server'), '4.1');
  const protocol = resolveScrcpyProtocol('4.0');
  assert.throws(() => resolveScrcpyProtocol('2.4'), /Unsupported scrcpy server protocol/);
  assert.equal(resolveScrcpyProtocol('3.1').version, '3.1');

  const videoHeader = new Uint8Array(16);
  const headerView = new DataView(videoHeader.buffer);
  headerView.setUint32(0, SCRCPY_H264_CODEC_ID, false);
  headerView.setUint32(4, 0x80000000, false);
  headerView.setUint32(8, 360, false);
  headerView.setUint32(12, 640, false);
  assert.equal(protocol.videoHeaderBytes, 16);
  assert.deepEqual(protocol.parseVideoHeader(videoHeader), {
    codecId: SCRCPY_H264_CODEC_ID,
    width: 360,
    height: 640,
  });
  assert.deepEqual(protocol.parseRecordHeader(videoHeader.subarray(4)), {
    kind: 'session',
    width: 360,
    height: 640,
  });

  const frameHeader = new Uint8Array(12);
  const frameView = new DataView(frameHeader.buffer);
  frameView.setBigInt64(0, (1n << 61n) | 123_456n, false);
  frameView.setUint32(8, 99, false);
  assert.deepEqual(protocol.parseFrameHeader(frameHeader), {
    pts: 123_456,
    size: 99,
    config: false,
    keyFrame: true,
  });

  const protocol3 = resolveScrcpyProtocol('3.1');
  const videoHeader3 = new Uint8Array(12);
  const headerView3 = new DataView(videoHeader3.buffer);
  headerView3.setUint32(0, SCRCPY_H264_CODEC_ID, false);
  headerView3.setUint32(4, 720, false);
  headerView3.setUint32(8, 1280, false);
  assert.equal(protocol3.videoHeaderBytes, 12);
  assert.deepEqual(protocol3.parseVideoHeader(videoHeader3), {
    codecId: SCRCPY_H264_CODEC_ID,
    width: 720,
    height: 1280,
  });

  const frameHeader3 = new Uint8Array(12);
  const frameView3 = new DataView(frameHeader3.buffer);
  frameView3.setBigInt64(0, (1n << 62n) | 123_456n, false);
  frameView3.setUint32(8, 99, false);
  assert.deepEqual(protocol3.parseFrameHeader(frameHeader3), {
    pts: 123_456,
    size: 99,
    config: false,
    keyFrame: true,
  });

  const key = protocol.encodeInjectKeycode({ action: 0, keycode: 66, metastate: 1 });
  assert.equal(key.length, 14);
  assert.equal(key[0], 0);
  assert.equal(new DataView(key.buffer).getUint32(2, false), 66);
  assert.equal(new DataView(key.buffer).getUint32(10, false), 1);

  const text = protocol.encodeInjectText('hello');
  assert.equal(text.length, 10);
  assert.equal(new DataView(text.buffer).getUint32(1, false), 5);

  const touch = protocol.encodeInjectTouch({
    action: 0,
    pointerId: -2,
    x: 10,
    y: 20,
    screenWidth: 720,
    screenHeight: 1280,
    pressure: 1,
    actionButton: 0,
    buttons: 0,
  });
  assert.equal(touch.length, 32);
  assert.equal(touch[0], 2);
  assert.equal(new DataView(touch.buffer).getUint16(18, false), 720);
  assert.equal(new DataView(touch.buffer).getUint16(22, false), 0xffff);

  const scroll = protocol.encodeInjectScroll({
    x: 1,
    y: 2,
    screenWidth: 720,
    screenHeight: 1280,
    hscroll: 0,
    vscroll: 1,
    buttons: 0,
  });
  assert.equal(scroll.length, 21);
  assert.equal(new DataView(scroll.buffer).getInt16(15, false), 32767);
  assert.deepEqual([...protocol.encodeResetVideo()], [17]);
  assert.equal(androidKeycodeForName('Enter'), 66);
  assert.equal(androidKeycodeForName('a'), 29);
  assert.equal(androidKeycodeForName('9'), 16);
  assert.equal(androidMetastate({ shift: true, control: true }), 1 | 64 | 4096 | 8192);
});

test('stream framing parses chunks split across arbitrary boundaries', () => {
  const metadata = encodeAndroidStreamFrame(ANDROID_STREAM_KIND.metadata, 0, new TextEncoder().encode('{"width":720}'));
  const video = encodeAndroidStreamFrame(ANDROID_STREAM_KIND.keyframe, 123_456, new Uint8Array([1, 2, 3]));
  const combined = new Uint8Array(metadata.length + video.length);
  combined.set(metadata, 0);
  combined.set(video, metadata.length);
  const parser = new AndroidStreamFrameParser();
  assert.deepEqual(parser.push(combined.slice(0, 5)), []);
  const frames = [...parser.push(combined.slice(5, 18)), ...parser.push(combined.slice(18))];
  assert.equal(frames.length, 2);
  assert.equal(frames[0]?.kind, ANDROID_STREAM_KIND.metadata);
  assert.equal(new TextDecoder().decode(frames[0]?.payload), '{"width":720}');
  assert.equal(frames[1]?.kind, ANDROID_STREAM_KIND.keyframe);
  assert.equal(frames[1]?.ptsMicroseconds, 123_456);
  assert.deepEqual([...(frames[1]?.payload ?? [])], [1, 2, 3]);
});

test('android plugin passes UI lint and builds standalone artifacts', async () => {
  const lint = lintPluginUi({ root: PLUGIN_ROOT });
  assert.equal(lint.ok, true, JSON.stringify(lint.violations));
  const build = await buildPlugin({ root: PLUGIN_ROOT });
  assert.equal(build.ok, true, build.error);
  assert.deepEqual(build.files, ['server.js', 'client.js', 'styles.css']);
  const css = await readFile(join(PLUGIN_ROOT, 'dist/styles.css'), 'utf8');
  assert.match(css, /^@layer dirijen-plugins \{/);
  assert.ok(css.includes('virtual-android-canvas'));
});

test('fake adb script supports device discovery and scrcpy session end-to-end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-virtual-android-'));
  const logPath = join(dir, 'adb.log');
  const controlLogPath = join(dir, 'control.log');
  const portPath = join(dir, 'reverse-port');
  const { createWebHostPorts } = await import(
    resolve(REPO_ROOT, 'packages/web/src/server/plugins/host-ports.ts')
  );
  const host = createWebHostPorts();
  const serverPath = join(dir, 'scrcpy-server');
  const fakeAdb = join(dir, 'adb');
  await writeFile(serverPath, 'The server version (4.0) does not match the client (');
  assert.equal(await detectScrcpyServerVersion(host.fs, serverPath), '4.0');
  const script = `#!/usr/bin/env bun
const fs = require('node:fs');
const net = require('node:net');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, args.join(' ') + '\\n');
if (args.includes('devices')) {
  process.stdout.write('List of devices attached\\nemulator-5554 device product:sdk model:Pixel_8 device:emu transport_id:1\\n');
  process.exit(0);
}
if (args.includes('push')) process.exit(0);
if (args.includes('reverse')) {
  const ri = args.indexOf('reverse');
  if (args[ri + 1] === '--remove') process.exit(0);
  const target = args[ri + 1] || '';
  const tcpArg = args[ri + 2] || '';
  if (target.startsWith('localabstract:scrcpy_') && tcpArg.startsWith('tcp:')) {
    fs.writeFileSync(${JSON.stringify(portPath)}, tcpArg.slice(4));
  }
  process.exit(0);
}
if (args.includes('screencap')) {
  process.stdout.write(Buffer.from(${JSON.stringify(PNG_BASE64)}, 'base64'));
  process.exit(0);
}
if (args.includes('dumpsys')) {
  process.stdout.write('mResumedActivity: ActivityRecord{x u0 com.example.app/.MainActivity t1}\\n');
  process.exit(0);
}
if (args.includes('shell') && args.some((arg) => arg.includes('app_process'))) {
  const port = Number(fs.readFileSync(${JSON.stringify(portPath)}, 'utf8'));
  const video = net.connect(port, '127.0.0.1');
  video.on('connect', () => {
    const meta = Buffer.alloc(64);
    meta.write('Fake Pixel', 0, 'utf8');
    const header = Buffer.alloc(16);
    header.writeUInt32BE(${SCRCPY_H264_CODEC_ID}, 0);
    header.writeUInt32BE(0x80000000, 4);
    header.writeUInt32BE(360, 8);
    header.writeUInt32BE(640, 12);
    video.write(Buffer.concat([meta, header]));
  });
  setTimeout(() => {
    const control = net.connect(port, '127.0.0.1');
    control.on('data', (chunk) => {
      fs.appendFileSync(${JSON.stringify(controlLogPath)}, chunk.toString('hex') + '\\n');
    });
    setTimeout(() => {
      const configHeader = Buffer.alloc(12);
      configHeader.writeBigUInt64BE(1n << 62n, 0);
      configHeader.writeUInt32BE(2, 8);
      const videoHeader = Buffer.alloc(12);
      videoHeader.writeBigUInt64BE((1n << 61n) | 77n, 0);
      videoHeader.writeUInt32BE(2, 8);
      if (!video.destroyed) {
        video.write(Buffer.concat([configHeader, Buffer.from([0x67, 0x42])]));
        video.write(Buffer.concat([videoHeader, Buffer.from([0x65, 0x88])]));
      }
    }, 150);
  }, 50);
  setTimeout(() => process.exit(0), 5000);
} else {
  process.exit(0);
}
`;
  await writeFile(fakeAdb, script);
  await chmod(fakeAdb, 0o755);
  const previousServer = process.env['DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER'];
  process.env['DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER'] = serverPath;

  try {
    const settings = normalizeSettings({
      adbPath: fakeAdb,
      scrcpyServerPath: serverPath,
      scrcpyServerVersion: '4.0',
      maxSize: 720,
    });
    const discovery = await listAndroidDevices(host, settings);
    assert.equal(discovery.adbAvailable, true);
    assert.equal(discovery.scrcpyServerAvailable, true);
    assert.equal(discovery.devices[0]?.serial, 'emulator-5554');

    const session = new VirtualAndroidSession(host);
    const status = await session.start(
      settings,
      { serial: 'emulator-5554', state: 'device', model: 'Pixel 8', androidVersion: '15' },
      fakeAdb,
      serverPath,
    );
    assert.equal(status.state, 'running');
    assert.equal(status.metadata?.width, 360);
    assert.equal(status.metadata?.height, 640);

    const stream = session.openStream('emulator-5554');
    const reader = stream.getReader();
    const parser = new AndroidStreamFrameParser();
    const seen: Array<{ kind: number; payload: Uint8Array }> = [];
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline && seen.length < 3) {
      const next = await reader.read();
      if (next.done) break;
      for (const frame of parser.push(next.value)) seen.push({ kind: frame.kind, payload: frame.payload });
    }
    await reader.cancel();
    assert.equal(seen[0]?.kind, ANDROID_STREAM_KIND.metadata);
    assert.ok(seen.some((frame) => frame.kind === ANDROID_STREAM_KIND.keyframe));

    await session.applyInput({ type: 'touch', action: 'down', x: 10, y: 20, pointerId: -2 });
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 80));
    const controlLog = await readFile(controlLogPath, 'utf8');
    const controlChunks = controlLog
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => Buffer.from(line, 'hex'));
    assert.ok(controlChunks.some((chunk) => chunk.length === 32 && chunk[0] === 2));

    const shot = await session.captureScreenshot();
    assert.equal(shot.width, 1);
    assert.equal(shot.height, 1);
    assert.equal(shot.serial, 'emulator-5554');
    assert.equal(shot.packageName, 'com.example.app');

    await session.stop();
    assert.equal(session.getStatus().state, 'stopped');
    const log = await readFile(logPath, 'utf8');
    assert.match(log, /push/);
    assert.match(log, /reverse localabstract:scrcpy_[0-9a-f]+ tcp:\d+/);
    assert.match(log, /reverse --remove localabstract:scrcpy_/);
    assert.match(log, /shell rm -f \/data\/local\/tmp\/dirijen-scrcpy-/);
  } finally {
    if (previousServer === undefined) delete process.env['DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER'];
    else process.env['DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER'] = previousServer;
    await rm(dir, { recursive: true, force: true });
  }
});

test('virtual-android routes reject screenshot while stopped', async () => {
  const { onStart } = await import('../src/server.ts');
  let mounted: { request: (path: string, init?: RequestInit) => Promise<Response> } | undefined;
  await onStart({
    scopedDb: { settings: () => undefined },
    host: createFakeHost(),
    routes: {
      mount(_prefix: string, app: { request: (path: string, init?: RequestInit) => Promise<Response> }) {
        mounted = app;
      },
    },
  } as never);
  assert.ok(mounted);
  const res = await mounted.request('/screenshot', { method: 'POST' });
  assert.equal(res.status, 409);
  const streamRes = await mounted.request('/stream?serial=missing');
  assert.equal(streamRes.status, 409);
});
