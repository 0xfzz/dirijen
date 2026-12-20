/**
 * One active Android mirror session: scrcpy server lifecycle, loopback video
 * and control sockets, H.264 frame fan-out, serialized input, screenshots, and
 * idle cleanup. Switching devices stops the previous session first.
 */
import type { Socket } from 'node:net';
import { clamp, errorMessage, sleep } from '@dirijen/web-sdk';
import { captureAndroidScreenshot, probeForegroundPackage } from './adb.ts';
import { launchScrcpy, type ScrcpyLaunch } from './scrcpy-launcher.ts';
import {
  ANDROID_KEY_ACTION,
  ANDROID_KEYCODE,
  ANDROID_MOTION_ACTION,
  ANDROID_MOTION_BUTTON,
  androidKeycodeForName,
  androidMetastate,
  androidNavigationKeycode,
  detectScrcpyServerVersion,
  resolveScrcpyProtocol,
  SCRCPY_H264_CODEC_ID,
  type ScrcpyProtocol,
} from './scrcpy-protocol.ts';
import {
  ANDROID_STREAM_KIND,
  type AndroidDeviceInfo,
  type AndroidInputEvent,
  type AndroidScreenshotResponse,
  type AndroidSessionMetadata,
  type AndroidStatus,
  encodeAndroidStreamFrame,
  MAX_VIDEO_FRAME_BYTES,
  normalizeSettings,
  type VirtualAndroidSettings,
} from './shared.ts';

const DEFAULT_STARTUP_TIMEOUT_MS = 15_000;
const MAX_INPUT_DURATION_MS = 1_500;
const DEFAULT_POINTER_ID = -2; // scrcpy generic finger
const MOVE_STEP_MS = 16;

interface StreamSubscriber {
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
}

class SocketReader {
  readonly #iterator: AsyncIterator<Uint8Array | Buffer>;
  #buffer = new Uint8Array(0);

  constructor(socket: Socket) {
    this.#iterator = socket[Symbol.asyncIterator]();
  }

  async readExact(length: number): Promise<Uint8Array> {
    while (this.#buffer.length < length) {
      const next = await this.#iterator.next();
      if (next.done === true) throw new Error('scrcpy stream closed unexpectedly.');
      const chunk = new Uint8Array(next.value);
      if (chunk.length === 0) continue;
      const merged = new Uint8Array(this.#buffer.length + chunk.length);
      merged.set(this.#buffer, 0);
      merged.set(chunk, this.#buffer.length);
      this.#buffer = merged;
    }
    const result = this.#buffer.slice(0, length);
    this.#buffer = this.#buffer.slice(length);
    return result;
  }
}

async function acceptWithRetry(launch: ScrcpyLaunch, deadlineMs: number): Promise<Socket> {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (launch.exited()) {
      throw new Error(`scrcpy server exited before connecting.\n${launch.logs()}`.trim());
    }
    const remaining = deadline - Date.now();
    const socket = await launch.acceptConnection(Math.min(250, Math.max(25, remaining)));
    if (socket !== null) return socket;
  }
  throw new Error(`Timed out waiting for the scrcpy server to connect.\n${launch.logs()}`.trim());
}

export class VirtualAndroidSession {
  #state: AndroidStatus['state'] = 'stopped';
  #serial: string | null = null;
  #error: string | null = null;
  #metadata: AndroidSessionMetadata | null = null;
  #settings = normalizeSettings({});
  #adbPath: string | null = null;
  #scrcpyServerPath: string | null = null;
  #protocol: ScrcpyProtocol | null = null;
  #launch: ScrcpyLaunch | null = null;
  #videoSocket: Socket | null = null;
  #controlSocket: Socket | null = null;
  #codecConfig: Uint8Array | null = null;
  #subscribers = new Set<StreamSubscriber>();
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #inputChain: Promise<void> = Promise.resolve();

  getStatus(): AndroidStatus {
    return {
      state: this.#state,
      serial: this.#serial,
      metadata: this.#metadata,
      error: this.#error,
      adbPath: this.#adbPath,
      scrcpyServerPath: this.#scrcpyServerPath,
    };
  }

  async start(
    settingsInput: VirtualAndroidSettings,
    device: AndroidDeviceInfo & { packageName?: string },
    adbPath: string,
    serverPath: string,
  ): Promise<AndroidStatus> {
    await this.stop();
    const settings = normalizeSettings(settingsInput);
    this.#settings = settings;
    this.#serial = device.serial;
    this.#adbPath = adbPath;
    this.#scrcpyServerPath = serverPath;
    this.#state = 'starting';
    this.#error = null;
    this.#metadata = null;
    this.#codecConfig = null;
    try {
      const configuredVersion = settings.scrcpyServerVersion?.trim() ?? '';
      const detectedVersion =
        configuredVersion === ''
          ? await detectScrcpyServerVersion(serverPath).catch(() => null)
          : configuredVersion;
      const version = detectedVersion ?? '4.0';
      const protocol = resolveScrcpyProtocol(version);
      const launch = await launchScrcpy({
        adbPath,
        serverPath,
        serial: device.serial,
        version,
        settings,
      });
      this.#launch = launch;
      const videoSocket = await acceptWithRetry(launch, DEFAULT_STARTUP_TIMEOUT_MS);
      this.#videoSocket = videoSocket;
      const reader = new SocketReader(videoSocket);
      const deviceMetaBytes = await reader.readExact(64);
      const deviceName = Buffer.from(deviceMetaBytes).toString('utf8').replace(/\0+$/g, '').trim();
      const headerBytes = await reader.readExact(protocol.videoHeaderBytes);
      const header = protocol.parseVideoHeader(headerBytes);
      if (header.codecId === 0) throw new Error('scrcpy server disabled the video stream.');
      if (header.codecId === 1) throw new Error('scrcpy server reported a video configuration error.');
      if (header.codecId !== SCRCPY_H264_CODEC_ID) {
        throw new Error(`scrcpy server returned unsupported codec id 0x${header.codecId.toString(16)}.`);
      }
      if (header.width <= 0 || header.height <= 0) {
        throw new Error('scrcpy server returned invalid video dimensions.');
      }
      const controlSocket = await acceptWithRetry(launch, 5_000);
      this.#controlSocket = controlSocket;
      this.#protocol = protocol;
      this.#metadata = {
        serial: device.serial,
        deviceName: deviceName !== '' ? deviceName : device.serial,
        model: device.model?.trim() || deviceName || device.serial,
        androidVersion: device.androidVersion?.trim() ?? '',
        width: header.width,
        height: header.height,
        codec: 'h264',
        ...(device.resolution !== undefined ? { nativeResolution: device.resolution } : {}),
      };
      this.#state = 'running';
      this.#error = null;
      this.#touch();
      launch.process.once('exit', () => {
        if (this.#state === 'running') {
          this.#state = 'error';
          this.#error = `scrcpy server exited.\n${launch.logs()}`.trim();
          this.#closeSubscribers(new Error(this.#error));
          void this.#cleanupResources();
        }
      });
      void this.#pumpVideo(reader).catch((error: unknown) => {
        if (this.#state !== 'running') return;
        void this.#fail(errorMessage(error));
      });
      return this.getStatus();
    } catch (error) {
      const message = errorMessage(error);
      await this.#cleanupResources();
      this.#state = 'error';
      this.#error = message;
      throw error;
    }
  }

  async stop(): Promise<AndroidStatus> {
    this.#clearIdleTimer();
    this.#state = 'stopped';
    this.#error = null;
    this.#metadata = null;
    this.#serial = null;
    this.#protocol = null;
    this.#codecConfig = null;
    this.#closeSubscribers();
    await this.#cleanupResources();
    return this.getStatus();
  }

  async #fail(message: string): Promise<void> {
    this.#state = 'error';
    this.#error = message;
    this.#closeSubscribers(new Error(message));
    await this.#cleanupResources();
  }

  async #cleanupResources(): Promise<void> {
    this.#clearIdleTimer();
    this.#videoSocket?.destroy();
    this.#videoSocket = null;
    this.#controlSocket?.destroy();
    this.#controlSocket = null;
    const launch = this.#launch;
    this.#launch = null;
    if (launch !== null) {
      await launch.stop().catch(() => undefined);
    }
  }

  #closeSubscribers(error?: Error): void {
    const subscribers = [...this.#subscribers];
    this.#subscribers.clear();
    for (const sub of subscribers) {
      try {
        if (error !== undefined) sub.controller.error(error);
        else sub.controller.close();
      } catch {
        // Subscriber may already be closed.
      }
    }
  }

  #applySessionSize(width: number, height: number): void {
    if (width <= 0 || height <= 0) {
      throw new Error('scrcpy server returned invalid video dimensions.');
    }
    const metadata = this.#metadata;
    if (metadata === null || (metadata.width === width && metadata.height === height)) return;
    this.#metadata = { ...metadata, width, height };
    const frame = this.#metadataFrame();
    if (frame === null) return;
    for (const subscriber of [...this.#subscribers]) {
      try {
        subscriber.controller.enqueue(frame);
      } catch {
        this.#subscribers.delete(subscriber);
      }
    }
  }

  async #pumpVideo(reader: SocketReader): Promise<void> {
    const protocol = this.#protocol;
    if (protocol === null) throw new Error('scrcpy protocol is not initialized.');
    for (;;) {
      const headerBytes = await reader.readExact(12);
      const record = protocol.parseRecordHeader(headerBytes);
      if (record.kind === 'session') {
        this.#applySessionSize(record.width, record.height);
        continue;
      }
      if (record.size > MAX_VIDEO_FRAME_BYTES) {
        throw new Error(`scrcpy video packet is too large (${record.size} bytes).`);
      }
      const payload = await reader.readExact(record.size);
      if (record.config) {
        this.#codecConfig = payload;
        this.#broadcast(ANDROID_STREAM_KIND.codecConfig, record.pts, payload);
      } else {
        this.#broadcast(
          record.keyFrame ? ANDROID_STREAM_KIND.keyframe : ANDROID_STREAM_KIND.video,
          record.pts,
          payload,
        );
      }
    }
  }

  #broadcast(
    kind: (typeof ANDROID_STREAM_KIND)[keyof typeof ANDROID_STREAM_KIND],
    pts: number,
    payload: Uint8Array,
  ): void {
    if (this.#subscribers.size === 0) return;
    const frame = encodeAndroidStreamFrame(kind, pts, payload);
    for (const subscriber of [...this.#subscribers]) {
      if (
        kind === ANDROID_STREAM_KIND.video &&
        subscriber.controller.desiredSize !== null &&
        subscriber.controller.desiredSize < -64
      ) {
        continue;
      }
      try {
        subscriber.controller.enqueue(frame);
      } catch {
        this.#subscribers.delete(subscriber);
      }
    }
  }

  #metadataFrame(): Uint8Array | null {
    const metadata = this.#metadata;
    if (metadata === null) return null;
    const payload = new TextEncoder().encode(
      JSON.stringify({
        type: 'metadata',
        serial: metadata.serial,
        deviceName: metadata.deviceName,
        model: metadata.model,
        androidVersion: metadata.androidVersion,
        width: metadata.width,
        height: metadata.height,
        codec: metadata.codec,
        ...(metadata.nativeResolution !== undefined ? { nativeResolution: metadata.nativeResolution } : {}),
      }),
    );
    return encodeAndroidStreamFrame(ANDROID_STREAM_KIND.metadata, 0, payload);
  }

  #sendControl(bytes: Uint8Array): void {
    const socket = this.#controlSocket;
    if (socket === null || socket.destroyed) throw new Error('Android control socket is not connected.');
    socket.write(bytes);
  }

  #sendResetVideo(): void {
    if (this.#protocol === null || this.#controlSocket === null) return;
    try {
      this.#sendControl(this.#protocol.encodeResetVideo());
    } catch {
      // Next subscriber/keyframe will retry; a closed socket is handled by pump.
    }
  }

  openStream(serial: string, signal?: AbortSignal): ReadableStream<Uint8Array> {
    if (this.#state !== 'running' || this.#metadata === null) {
      throw new Error('Virtual Android is not running.');
    }
    if (this.#metadata.serial !== serial) {
      throw new Error(`Active Android device is '${this.#metadata.serial}', not '${serial}'.`);
    }
    let subscriber: StreamSubscriber | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        subscriber = { controller };
        this.#subscribers.add(subscriber);
        const metadataFrame = this.#metadataFrame();
        if (metadataFrame !== null) controller.enqueue(metadataFrame);
        if (this.#codecConfig !== null) {
          controller.enqueue(encodeAndroidStreamFrame(ANDROID_STREAM_KIND.codecConfig, 0, this.#codecConfig));
        }
        this.#sendResetVideo();
        this.#touch();
        if (signal !== undefined) {
          const remove = (): void => {
            if (subscriber !== undefined) this.#subscribers.delete(subscriber);
            try {
              controller.close();
            } catch {
              // Stream already closed.
            }
          };
          if (signal.aborted) {
            remove();
            return;
          }
          signal.addEventListener('abort', remove, { once: true });
        }
      },
      cancel: () => {
        if (subscriber !== undefined) this.#subscribers.delete(subscriber);
      },
    });
    return stream;
  }

  async applyInput(event: AndroidInputEvent): Promise<void> {
    if (this.#state !== 'running' || this.#metadata === null) {
      throw new Error('Virtual Android is not running.');
    }
    const run = this.#inputChain.then(() => this.#applyInputSerialized(event));
    this.#inputChain = run.catch(() => undefined);
    return run;
  }

  #pointerId(pointerId: number | undefined): number {
    if (pointerId === undefined) return DEFAULT_POINTER_ID;
    return pointerId;
  }

  #touchEvent(action: 'down' | 'move' | 'up', x: number, y: number, pointerId?: number): Uint8Array {
    const metadata = this.#metadata;
    const protocol = this.#protocol;
    if (metadata === null || protocol === null) throw new Error('Virtual Android is not running.');
    return protocol.encodeInjectTouch({
      action: ANDROID_MOTION_ACTION[action],
      pointerId: this.#pointerId(pointerId),
      x: clamp(x, 0, metadata.width - 1),
      y: clamp(y, 0, metadata.height - 1),
      screenWidth: metadata.width,
      screenHeight: metadata.height,
      pressure: action === 'up' ? 0 : 1,
      actionButton: ANDROID_MOTION_BUTTON.none,
      buttons: ANDROID_MOTION_BUTTON.none,
    });
  }

  async #applyInputSerialized(event: AndroidInputEvent): Promise<void> {
    if (this.#state !== 'running' || this.#metadata === null || this.#protocol === null) {
      throw new Error('Virtual Android is not running.');
    }
    const protocol = this.#protocol;
    const metadata = this.#metadata;
    this.#touch();
    switch (event.type) {
      case 'touch':
        this.#sendControl(this.#touchEvent(event.action, event.x, event.y, event.pointerId));
        return;
      case 'tap':
        this.#sendControl(this.#touchEvent('down', event.x, event.y));
        await sleep(MOVE_STEP_MS);
        this.#sendControl(this.#touchEvent('up', event.x, event.y));
        return;
      case 'swipe': {
        const steps = Math.max(
          2,
          Math.min(
            90,
            Math.round(
              clamp(event.durationMs ?? 250, MOVE_STEP_MS * 2, MAX_INPUT_DURATION_MS) / MOVE_STEP_MS,
            ),
          ),
        );
        this.#sendControl(this.#touchEvent('down', event.from.x, event.from.y));
        for (let step = 1; step <= steps; step += 1) {
          await sleep(MOVE_STEP_MS);
          const progress = step / steps;
          this.#sendControl(
            this.#touchEvent(
              step === steps ? 'up' : 'move',
              event.from.x + (event.to.x - event.from.x) * progress,
              event.from.y + (event.to.y - event.from.y) * progress,
            ),
          );
        }
        return;
      }
      case 'scroll':
        this.#sendControl(
          protocol.encodeInjectScroll({
            x: clamp(event.x, 0, metadata.width - 1),
            y: clamp(event.y, 0, metadata.height - 1),
            screenWidth: metadata.width,
            screenHeight: metadata.height,
            hscroll: clamp(event.deltaX / 400, -1, 1),
            vscroll: clamp(event.deltaY / 400, -1, 1),
            buttons: ANDROID_MOTION_BUTTON.none,
          }),
        );
        return;
      case 'key': {
        const metastate = androidMetastate(event);
        if (event.text !== undefined && event.text !== '' && event.action === 'down') {
          this.#sendControl(protocol.encodeInjectText(event.text));
          return;
        }
        if (event.keycode !== undefined) {
          this.#sendControl(
            protocol.encodeInjectKeycode({
              action: event.action === 'down' ? ANDROID_KEY_ACTION.down : ANDROID_KEY_ACTION.up,
              keycode: event.keycode,
              repeat: event.repeat ?? 0,
              metastate,
            }),
          );
          return;
        }
        const key = event.key ?? '';
        const mapped = androidKeycodeForName(key);
        if (mapped !== undefined) {
          this.#sendControl(
            protocol.encodeInjectKeycode({
              action: event.action === 'down' ? ANDROID_KEY_ACTION.down : ANDROID_KEY_ACTION.up,
              keycode: mapped,
              repeat: event.repeat ?? 0,
              metastate,
            }),
          );
          return;
        }
        if (event.action === 'down' && key.length === 1) {
          this.#sendControl(protocol.encodeInjectText(key));
          return;
        }
        throw new Error(`Unsupported Android key '${key}'.`);
      }
      case 'nav': {
        const keycode = androidNavigationKeycode(event.action);
        this.#sendControl(
          protocol.encodeInjectKeycode({ action: ANDROID_KEY_ACTION.down, keycode, repeat: 0, metastate: 0 }),
        );
        this.#sendControl(
          protocol.encodeInjectKeycode({ action: ANDROID_KEY_ACTION.up, keycode, repeat: 0, metastate: 0 }),
        );
        return;
      }
    }
  }

  async captureScreenshot(): Promise<AndroidScreenshotResponse> {
    if (
      this.#state !== 'running' ||
      this.#serial === null ||
      this.#metadata === null ||
      this.#adbPath === null
    ) {
      throw new Error('Virtual Android is not running.');
    }
    const serial = this.#serial;
    const adbPath = this.#adbPath;
    const metadata = this.#metadata;
    const screenshot = await captureAndroidScreenshot(adbPath, serial);
    const packageName = await probeForegroundPackage(adbPath, serial).catch(() => undefined);
    this.#touch();
    return {
      pngBase64: screenshot.bytes.toString('base64'),
      width: screenshot.width,
      height: screenshot.height,
      serial,
      model: metadata.model,
      androidVersion: metadata.androidVersion,
      ...(packageName !== undefined && packageName !== '' ? { packageName } : {}),
      capturedAt: Date.now(),
    };
  }

  #touch(): void {
    this.#clearIdleTimer();
    if (this.#state !== 'running' || this.#settings.idleMinutes <= 0) return;
    const timer = setTimeout(() => {
      void this.stop().catch(() => undefined);
    }, this.#settings.idleMinutes * 60_000);
    (timer as { unref?: () => void }).unref?.();
    this.#idleTimer = timer;
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer !== null) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = null;
    }
  }
}

export const ANDROID_KEYCODE_FOR_TESTS = ANDROID_KEYCODE;
