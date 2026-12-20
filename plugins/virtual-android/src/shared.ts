export const PLUGIN_ID = 'virtual-android';
export const PAGE_PATH = '/android';
export const COMMAND_OPEN_ID = 'virtual-android.open';

export const DEFAULT_MAX_SIZE = 720;
export const DEFAULT_VIDEO_BIT_RATE = 4_000_000;
export const DEFAULT_MAX_FPS = 30;
export const DEFAULT_IDLE_MINUTES = 10;
export const MIN_MAX_SIZE = 240;
export const MAX_MAX_SIZE = 2560;
export const MIN_VIDEO_BIT_RATE = 250_000;
export const MAX_VIDEO_BIT_RATE = 50_000_000;
export const MIN_MAX_FPS = 1;
export const MAX_MAX_FPS = 120;

export const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_FRAME_BYTES = 8 * 1024 * 1024;

export interface VirtualAndroidSettings {
  readonly adbPath?: string;
  readonly scrcpyServerPath?: string;
  readonly scrcpyServerVersion?: string;
  readonly maxSize?: number;
  readonly videoBitRate?: number;
  readonly maxFps?: number;
  readonly idleMinutes?: number;
  readonly stayAwake?: boolean;
}

export function normalizeSettings(raw: unknown): Required<VirtualAndroidSettings> {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const clampNumber = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.min(max, Math.max(min, Math.round(value)))
      : fallback;
  const maxSize = Math.min(
    MAX_MAX_SIZE,
    Math.max(
      MIN_MAX_SIZE,
      Math.round(clampNumber(record['maxSize'], DEFAULT_MAX_SIZE, MIN_MAX_SIZE, MAX_MAX_SIZE) / 8) * 8,
    ),
  );
  const adbPath =
    typeof record['adbPath'] === 'string' && record['adbPath'].trim() !== ''
      ? record['adbPath'].trim()
      : 'adb';
  return {
    adbPath,
    scrcpyServerPath: typeof record['scrcpyServerPath'] === 'string' ? record['scrcpyServerPath'].trim() : '',
    scrcpyServerVersion:
      typeof record['scrcpyServerVersion'] === 'string' ? record['scrcpyServerVersion'].trim() : '',
    maxSize,
    videoBitRate: clampNumber(
      record['videoBitRate'],
      DEFAULT_VIDEO_BIT_RATE,
      MIN_VIDEO_BIT_RATE,
      MAX_VIDEO_BIT_RATE,
    ),
    maxFps: clampNumber(record['maxFps'], DEFAULT_MAX_FPS, MIN_MAX_FPS, MAX_MAX_FPS),
    idleMinutes: clampNumber(record['idleMinutes'], DEFAULT_IDLE_MINUTES, 0, 1440),
    stayAwake: typeof record['stayAwake'] === 'boolean' ? record['stayAwake'] : true,
  };
}

export type AdbDeviceState = 'device' | 'unauthorized' | 'offline' | 'no permissions' | 'unknown';

export interface AndroidDeviceInfo {
  readonly serial: string;
  readonly state: AdbDeviceState;
  readonly model?: string | undefined;
  readonly product?: string | undefined;
  readonly device?: string | undefined;
  readonly transportId?: string | undefined;
  readonly androidVersion?: string | undefined;
  readonly resolution?: { readonly width: number; readonly height: number } | undefined;
}

export interface AndroidDevicesResponse {
  readonly adbAvailable: boolean;
  readonly scrcpyServerAvailable: boolean;
  readonly adbPath: string | null;
  readonly scrcpyServerPath: string | null;
  readonly error: string | null;
  readonly devices: readonly AndroidDeviceInfo[];
}

export type AndroidSessionState = 'stopped' | 'starting' | 'running' | 'error';

export interface AndroidSessionMetadata {
  readonly serial: string;
  readonly deviceName: string;
  readonly model: string;
  readonly androidVersion: string;
  readonly width: number;
  readonly height: number;
  readonly codec: 'h264';
  readonly nativeResolution?: { readonly width: number; readonly height: number } | undefined;
}

export interface AndroidStatus {
  readonly state: AndroidSessionState;
  readonly serial: string | null;
  readonly metadata: AndroidSessionMetadata | null;
  readonly error: string | null;
  readonly adbPath: string | null;
  readonly scrcpyServerPath: string | null;
}

export interface AndroidScreenshotResponse {
  readonly pngBase64: string;
  readonly width: number;
  readonly height: number;
  readonly serial: string;
  readonly model: string;
  readonly androidVersion: string;
  readonly packageName?: string | undefined;
  readonly capturedAt: number;
}

export type AndroidInputAction = 'down' | 'move' | 'up';

export type AndroidNavAction = 'back' | 'home' | 'app-switch' | 'power';

export type AndroidInputEvent =
  | {
      readonly type: 'touch';
      readonly action: AndroidInputAction;
      readonly x: number;
      readonly y: number;
      readonly pointerId?: number | undefined;
    }
  | { readonly type: 'tap'; readonly x: number; readonly y: number }
  | {
      readonly type: 'swipe';
      readonly from: { readonly x: number; readonly y: number };
      readonly to: { readonly x: number; readonly y: number };
      readonly durationMs?: number | undefined;
    }
  | {
      readonly type: 'scroll';
      readonly x: number;
      readonly y: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | {
      readonly type: 'key';
      readonly action: 'down' | 'up';
      readonly key?: string | undefined;
      readonly keycode?: number | undefined;
      readonly text?: string | undefined;
      readonly control?: boolean | undefined;
      readonly alt?: boolean | undefined;
      readonly meta?: boolean | undefined;
      readonly shift?: boolean | undefined;
      readonly repeat?: number | undefined;
    }
  | { readonly type: 'nav'; readonly action: AndroidNavAction };

export const ANDROID_STREAM_KIND = {
  metadata: 1,
  codecConfig: 2,
  video: 3,
  keyframe: 4,
  status: 5,
} as const;

export type AndroidStreamKind = (typeof ANDROID_STREAM_KIND)[keyof typeof ANDROID_STREAM_KIND];

const STREAM_FRAME_HEADER_BYTES = 13;

/** `[4-byte length][1-byte kind][8-byte pts][payload]`, big-endian. */
export function encodeAndroidStreamFrame(
  kind: AndroidStreamKind,
  ptsMicroseconds: number,
  payload: Uint8Array,
): Uint8Array {
  const length = 9 + payload.length;
  const frame = new Uint8Array(4 + length);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, length, false);
  frame[4] = kind;
  view.setBigInt64(5, BigInt(Math.round(ptsMicroseconds)), false);
  frame.set(payload, STREAM_FRAME_HEADER_BYTES);
  return frame;
}

export interface DecodedAndroidStreamFrame {
  readonly kind: AndroidStreamKind;
  readonly ptsMicroseconds: number;
  readonly payload: Uint8Array;
}

/** Incremental parser for the framed scrcpy H.264 stream. */
export class AndroidStreamFrameParser {
  #buffer = new Uint8Array(0);

  push(chunk: Uint8Array): DecodedAndroidStreamFrame[] {
    if (chunk.length === 0) return [];
    const merged = new Uint8Array(this.#buffer.length + chunk.length);
    merged.set(this.#buffer, 0);
    merged.set(chunk, this.#buffer.length);
    this.#buffer = merged;
    const frames: DecodedAndroidStreamFrame[] = [];
    for (;;) {
      if (this.#buffer.length < 4) break;
      const view = new DataView(this.#buffer.buffer, this.#buffer.byteOffset, this.#buffer.byteLength);
      const length = view.getUint32(0, false);
      if (length < 9 || length > MAX_VIDEO_FRAME_BYTES + 9) {
        throw new Error('Invalid Android stream frame length.');
      }
      if (this.#buffer.length < 4 + length) break;
      const kind = this.#buffer[4] as AndroidStreamKind;
      const pts = Number(view.getBigInt64(5, false));
      const payload = this.#buffer.slice(STREAM_FRAME_HEADER_BYTES, 4 + length);
      frames.push({ kind, ptsMicroseconds: pts, payload });
      this.#buffer = this.#buffer.slice(4 + length);
    }
    return frames;
  }
}

export function androidInstallHint(missing: 'adb' | 'scrcpy'): string {
  return missing === 'adb'
    ? 'adb was not found. Install Android platform tools (for example android-tools-adb) or set adbPath / DIRIJEN_VIRTUAL_ANDROID_ADB.'
    : 'scrcpy-server was not found. Install scrcpy or set scrcpyServerPath / DIRIJEN_VIRTUAL_ANDROID_SCRCPY_SERVER.';
}
