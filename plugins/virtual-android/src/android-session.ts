/**
 * One active Android mirror session: scrcpy server lifecycle, loopback video
 * and control sockets, H.264 frame fan-out, serialized input, screenshots, and
 * idle cleanup. Switching devices stops the previous session first.
 */
import { IdleController } from '@dirijen/plugin-annotation/server';
import { clamp, errorMessage } from '@dirijen/web-sdk';
import type { PluginHostPorts, PluginNetworkSocket } from '@dirijen/web-sdk/server';
import { captureAndroidScreenshot, probeForegroundPackage } from './adb.ts';
import { ANDROID_INPUT_TIMING, type AndroidInputContext, applyAndroidInput } from './input-specs.ts';
import {
  launchScrcpy,
  SCRCPY_ACCEPT_MIN_MS,
  SCRCPY_ACCEPT_POLL_MS,
  type ScrcpyLaunch,
} from './scrcpy-launcher.ts';
import {
  ANDROID_KEY_ACTION,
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
const CONTROL_STARTUP_TIMEOUT_MS = 5_000;
const DEFAULT_POINTER_ID = -2; // scrcpy generic finger

export const ANDROID_TIMING = {
  startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS,
  controlStartupTimeoutMs: CONTROL_STARTUP_TIMEOUT_MS,
  inputStepMs: ANDROID_INPUT_TIMING.stepMs,
  maxInputDurationMs: ANDROID_INPUT_TIMING.maxDurationMs,
} as const;

interface StreamSubscriber {
  readonly controller: ReadableStreamDefaultController<Uint8Array>;
}

class SocketReader {
  readonly #chunks: Uint8Array[] = [];
  #buffer = new Uint8Array(0);
  #closed = false;
  #error: Error | null = null;
  #waiter: {
    readonly resolve: (chunk: Uint8Array | null) => void;
    readonly reject: (error: Error) => void;
  } | null = null;
  readonly #unsubscribers: Array<() => void>;

  constructor(socket: PluginNetworkSocket) {
    this.#unsubscribers = [
      socket.onData((chunk) => {
        if (this.#waiter !== null) {
          const waiter = this.#waiter;
          this.#waiter = null;
          waiter.resolve(chunk);
          return;
        }
        this.#chunks.push(chunk);
      }),
      socket.onClose(() => {
        if (this.#closed) return;
        this.#closed = true;
        if (this.#waiter !== null) {
          const waiter = this.#waiter;
          this.#waiter = null;
          waiter.resolve(null);
        }
      }),
      socket.onError((error) => {
        if (this.#closed) return;
        this.#closed = true;
        this.#error = error;
        if (this.#waiter !== null) {
          const waiter = this.#waiter;
          this.#waiter = null;
          waiter.reject(error);
        }
      }),
    ];
  }

  dispose(): void {
    for (const unsubscribe of this.#unsubscribers.splice(0)) unsubscribe();
    this.#closed = true;
    if (this.#waiter !== null) {
      const waiter = this.#waiter;
      this.#waiter = null;
      waiter.resolve(null);
    }
  }

  async #readChunk(): Promise<Uint8Array | null> {
    const queued = this.#chunks.shift();
    if (queued !== undefined) return queued;
    if (this.#error !== null) {
      const error = this.#error;
      this.#error = null;
      throw error;
    }
    if (this.#closed) return null;
    return new Promise<Uint8Array | null>((resolve, reject) => {
      this.#waiter = { resolve, reject };
    });
  }

  async readExact(length: number): Promise<Uint8Array> {
    while (this.#buffer.length < length) {
      const next = await this.#readChunk();
      if (next === null) throw new Error('scrcpy stream closed unexpectedly.');
      const chunk = next;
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

async function acceptWithRetry(
  host: PluginHostPorts,
  launch: ScrcpyLaunch,
  deadlineMs: number,
): Promise<PluginNetworkSocket> {
  const deadline = host.clock.now() + deadlineMs;
  while (host.clock.now() < deadline) {
    if (launch.exited()) {
      throw new Error(`scrcpy server exited before connecting.\n${launch.logs()}`.trim());
    }
    const remaining = deadline - host.clock.now();
    const socket = await launch.acceptConnection(
      Math.min(SCRCPY_ACCEPT_POLL_MS, Math.max(SCRCPY_ACCEPT_MIN_MS, remaining)),
    );
    if (socket !== null) return socket;
  }
  throw new Error(`Timed out waiting for the scrcpy server to connect.\n${launch.logs()}`.trim());
}

export class VirtualAndroidSession {
  #state: AndroidStatus['state'] = 'stopped';
  #serial: string | null = null;
  #error: string | null = null;
  #metadata: AndroidSessionMetadata | null = null;
  #adbPath: string | null = null;
  #scrcpyServerPath: string | null = null;
  #protocol: ScrcpyProtocol | null = null;
  #launch: ScrcpyLaunch | null = null;
  #videoSocket: PluginNetworkSocket | null = null;
  #videoReader: SocketReader | null = null;
  #controlSocket: PluginNetworkSocket | null = null;
  #codecConfig: Uint8Array | null = null;
  #subscribers = new Set<StreamSubscriber>();
  readonly #idle: IdleController;
  #inputChain: Promise<void> = Promise.resolve();
  #lifecycleChain: Promise<void> = Promise.resolve();
  #generation = 0;
  #generationController: AbortController | null = null;
  readonly #host: PluginHostPorts;

  constructor(host: PluginHostPorts) {
    this.#host = host;
    this.#idle = new IdleController({
      scheduler: host.scheduler,
      onIdle: () => this.stop().catch(() => undefined),
    });
  }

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
    const generation = this.#advanceGeneration();
    return this.#enqueueLifecycle(() =>
      this.#startAtGeneration(settingsInput, device, adbPath, serverPath, generation),
    );
  }

  #advanceGeneration(): number {
    this.#generation += 1;
    this.#generationController?.abort(new Error('Virtual Android session was superseded.'));
    this.#generationController = new AbortController();
    return this.#generation;
  }

  #enqueueLifecycle<T>(operation: () => Promise<T>): Promise<T> {
    const running = this.#lifecycleChain.then(operation);
    this.#lifecycleChain = running.then(
      () => undefined,
      () => undefined,
    );
    return running;
  }

  #assertGeneration(generation: number): void {
    if (generation !== this.#generation) throw new Error('Virtual Android session was superseded.');
  }

  #assertRunningGeneration(generation: number): void {
    this.#assertGeneration(generation);
    if (this.#state !== 'running' || this.#metadata === null || this.#protocol === null) {
      throw new Error('Virtual Android is not running.');
    }
  }

  async #awaitGeneration<T>(operation: Promise<T>, generation: number): Promise<T> {
    this.#assertGeneration(generation);
    const controller = this.#generationController;
    if (controller === null) throw new Error('Virtual Android is not running.');
    let onAbort: (() => void) | undefined;
    const interrupted = new Promise<never>((_resolve, reject) => {
      onAbort = () =>
        reject(controller.signal.reason ?? new Error('Virtual Android session was superseded.'));
      if (controller.signal.aborted) onAbort();
      else controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const value = await Promise.race([operation, interrupted]);
      this.#assertGeneration(generation);
      return value;
    } finally {
      if (onAbort !== undefined) controller.signal.removeEventListener('abort', onAbort);
    }
  }

  async #startAtGeneration(
    settingsInput: VirtualAndroidSettings,
    device: AndroidDeviceInfo & { packageName?: string },
    adbPath: string,
    serverPath: string,
    generation: number,
  ): Promise<AndroidStatus> {
    if (generation !== this.#generation) return this.getStatus();
    await this.#stopCurrent();
    if (generation !== this.#generation) return this.getStatus();
    const settings = normalizeSettings(settingsInput);
    this.#idle.configure(settings.idleMinutes);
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
          ? await detectScrcpyServerVersion(this.#host.fs, serverPath).catch(() => null)
          : configuredVersion;
      this.#assertGeneration(generation);
      const version = detectedVersion ?? '4.0';
      const protocol = resolveScrcpyProtocol(version);
      const launch = await launchScrcpy({
        host: this.#host,
        adbPath,
        serverPath,
        serial: device.serial,
        version,
        settings,
      });
      this.#launch = launch;
      this.#assertGeneration(generation);
      const videoSocket = await this.#awaitGeneration(
        acceptWithRetry(this.#host, launch, ANDROID_TIMING.startupTimeoutMs),
        generation,
      );
      this.#videoSocket = videoSocket;
      const reader = new SocketReader(videoSocket);
      this.#videoReader = reader;
      const deviceMetaBytes = await this.#awaitGeneration(reader.readExact(64), generation);
      const deviceName = new TextDecoder().decode(deviceMetaBytes).replace(/\0+$/g, '').trim();
      const headerBytes = await this.#awaitGeneration(
        reader.readExact(protocol.videoHeaderBytes),
        generation,
      );
      const header = protocol.parseVideoHeader(headerBytes);
      if (header.codecId === 0) throw new Error('scrcpy server disabled the video stream.');
      if (header.codecId === 1) throw new Error('scrcpy server reported a video configuration error.');
      if (header.codecId !== SCRCPY_H264_CODEC_ID) {
        throw new Error(`scrcpy server returned unsupported codec id 0x${header.codecId.toString(16)}.`);
      }
      if (header.width <= 0 || header.height <= 0) {
        throw new Error('scrcpy server returned invalid video dimensions.');
      }
      const controlSocket = await this.#awaitGeneration(
        acceptWithRetry(this.#host, launch, ANDROID_TIMING.controlStartupTimeoutMs),
        generation,
      );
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
      launch.process.onExit(() => {
        if (generation === this.#generation && this.#launch === launch && this.#state === 'running') {
          this.#state = 'error';
          this.#error = `scrcpy server exited.\n${launch.logs()}`.trim();
          this.#closeSubscribers(new Error(this.#error));
          this.#generationController?.abort(new Error(this.#error));
          void this.#cleanupResources();
        }
      });
      void this.#pumpVideo(reader, protocol, generation).catch((error: unknown) => {
        if (generation !== this.#generation || this.#state !== 'running') return;
        void this.#fail(errorMessage(error));
      });
      return this.getStatus();
    } catch (error) {
      await this.#cleanupResources();
      if (generation !== this.#generation) return this.getStatus();
      this.#state = 'error';
      this.#error = errorMessage(error);
      throw error;
    }
  }

  async stop(): Promise<AndroidStatus> {
    this.#advanceGeneration();
    return this.#enqueueLifecycle(() => this.#stopCurrent());
  }

  async #stopCurrent(): Promise<AndroidStatus> {
    this.#idle.clear();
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
    this.#generationController?.abort(new Error(message));
    this.#closeSubscribers(new Error(message));
    await this.#cleanupResources();
  }

  async #cleanupResources(): Promise<void> {
    this.#idle.clear();
    this.#videoReader?.dispose();
    this.#videoReader = null;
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

  #applySessionSize(width: number, height: number, generation: number): void {
    this.#assertRunningGeneration(generation);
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

  async #pumpVideo(reader: SocketReader, protocol: ScrcpyProtocol, generation: number): Promise<void> {
    for (;;) {
      this.#assertGeneration(generation);
      const headerBytes = await reader.readExact(12);
      this.#assertGeneration(generation);
      const record = protocol.parseRecordHeader(headerBytes);
      if (record.kind === 'session') {
        this.#applySessionSize(record.width, record.height, generation);
        continue;
      }
      if (record.size > MAX_VIDEO_FRAME_BYTES) {
        throw new Error(`scrcpy video packet is too large (${record.size} bytes).`);
      }
      const payload = await reader.readExact(record.size);
      this.#assertGeneration(generation);
      if (record.config) {
        this.#codecConfig = payload;
        this.#broadcast(ANDROID_STREAM_KIND.codecConfig, record.pts, payload, generation);
      } else {
        this.#broadcast(
          record.keyFrame ? ANDROID_STREAM_KIND.keyframe : ANDROID_STREAM_KIND.video,
          record.pts,
          payload,
          generation,
        );
      }
    }
  }

  #broadcast(
    kind: (typeof ANDROID_STREAM_KIND)[keyof typeof ANDROID_STREAM_KIND],
    pts: number,
    payload: Uint8Array,
    generation: number,
  ): void {
    if (generation !== this.#generation || this.#subscribers.size === 0) return;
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

  #sendControl(bytes: Uint8Array, generation?: number): void {
    if (generation !== undefined) this.#assertRunningGeneration(generation);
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
    const generation = this.#generation;
    const run = this.#inputChain.then(() => this.#applyInputSerialized(event, generation));
    this.#inputChain = run.catch(() => undefined);
    return run;
  }

  #pointerId(pointerId: number | undefined): number {
    if (pointerId === undefined) return DEFAULT_POINTER_ID;
    return pointerId;
  }

  #touchEvent(
    action: 'down' | 'move' | 'up',
    x: number,
    y: number,
    pointerId: number | undefined,
  ): Uint8Array {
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

  async #applyInputSerialized(event: AndroidInputEvent, generation: number): Promise<void> {
    this.#assertRunningGeneration(generation);
    this.#touch();
    await applyAndroidInput(event, this.#inputContext(generation));
  }

  #inputContext(generation: number): AndroidInputContext {
    const protocol = this.#protocol;
    const metadata = this.#metadata;
    const controller = this.#generationController;
    if (protocol === null || metadata === null || controller === null) {
      throw new Error('Virtual Android is not running.');
    }
    return {
      sendTouch: (action, x, y, pointerId) => {
        this.#sendControl(this.#touchEvent(action, x, y, pointerId), generation);
      },
      sendScroll: (x, y, deltaX, deltaY) => {
        this.#sendControl(
          protocol.encodeInjectScroll({
            x: clamp(x, 0, metadata.width - 1),
            y: clamp(y, 0, metadata.height - 1),
            screenWidth: metadata.width,
            screenHeight: metadata.height,
            hscroll: clamp(deltaX / 400, -1, 1),
            vscroll: clamp(deltaY / 400, -1, 1),
            buttons: ANDROID_MOTION_BUTTON.none,
          }),
          generation,
        );
      },
      sendKeycode: (action, keycode, repeat, metastate) => {
        this.#sendControl(
          protocol.encodeInjectKeycode({
            action: action === 'down' ? ANDROID_KEY_ACTION.down : ANDROID_KEY_ACTION.up,
            keycode,
            repeat: repeat ?? 0,
            metastate: metastate ?? 0,
          }),
          generation,
        );
      },
      sendText: (text) => {
        this.#sendControl(protocol.encodeInjectText(text), generation);
      },
      keycodeForName: androidKeycodeForName,
      navigationKeycode: androidNavigationKeycode,
      metastate: androidMetastate,
      sleep: async (ms) => {
        this.#assertRunningGeneration(generation);
        await this.#host.scheduler.sleep(ms, controller.signal);
        this.#assertRunningGeneration(generation);
      },
    };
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
    const screenshot = await captureAndroidScreenshot(this.#host, adbPath, serial);
    const packageName = await probeForegroundPackage(this.#host, adbPath, serial).catch(() => undefined);
    this.#touch();
    return {
      pngBase64: Buffer.from(screenshot.bytes).toString('base64'),
      width: screenshot.width,
      height: screenshot.height,
      serial,
      model: metadata.model,
      androidVersion: metadata.androidVersion,
      ...(packageName !== undefined && packageName !== '' ? { packageName } : {}),
      capturedAt: this.#host.clock.now(),
    };
  }

  #touch(): void {
    if (this.#state !== 'running') {
      this.#idle.clear();
      return;
    }
    this.#idle.touch();
  }
}
