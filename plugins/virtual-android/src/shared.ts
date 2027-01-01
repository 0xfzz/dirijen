import {
  clampNumber,
  DEFAULT_PLUGIN_IDLE_MINUTES,
  MAX_PLUGIN_IDLE_MINUTES,
  type PluginMediaState,
  type PluginMediaStatus,
} from '@dirijen/plugin-annotation/runtime';
import { isRecord } from '@dirijen/web-sdk';

export const PLUGIN_ID = 'virtual-android';
export const PAGE_PATH = '/android';
export const COMMAND_OPEN_ID = 'virtual-android.open';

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

/**
 * Single typed settings spec for virtual-android. Defaults/ranges are
 * parity-tested against `dirijen.plugin.json` and consumed by
 * `normalizeSettings`.
 */
export const VIRTUAL_ANDROID_SETTINGS_SPEC = {
  adbPath: { type: 'string', default: 'adb' },
  scrcpyServerPath: { type: 'string', default: '' },
  scrcpyServerVersion: { type: 'string', default: '' },
  maxSize: { type: 'number', default: 720, minimum: 240, maximum: 2560, integer: true },
  videoBitRate: {
    type: 'number',
    default: 4_000_000,
    minimum: 250_000,
    maximum: 50_000_000,
    integer: true,
  },
  maxFps: { type: 'number', default: 30, minimum: 1, maximum: 120, integer: true },
  idleMinutes: {
    type: 'number',
    default: DEFAULT_PLUGIN_IDLE_MINUTES,
    minimum: 0,
    maximum: MAX_PLUGIN_IDLE_MINUTES,
    integer: true,
  },
  stayAwake: { type: 'boolean', default: true },
} as const;

export const MAX_SCREENSHOT_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_FRAME_BYTES = 8 * 1024 * 1024;

export function normalizeSettings(raw: unknown): Required<VirtualAndroidSettings> {
  const record = isRecord(raw) ? raw : {};
  const spec = VIRTUAL_ANDROID_SETTINGS_SPEC;
  const maxSize = Math.min(
    spec.maxSize.maximum,
    Math.max(
      spec.maxSize.minimum,
      Math.round(
        clampNumber(record['maxSize'], spec.maxSize.default, spec.maxSize.minimum, spec.maxSize.maximum, {
          integer: true,
        }) / 8,
      ) * 8,
    ),
  );
  const adbPath =
    typeof record['adbPath'] === 'string' && record['adbPath'].trim() !== ''
      ? record['adbPath'].trim()
      : spec.adbPath.default;
  return {
    adbPath,
    scrcpyServerPath: typeof record['scrcpyServerPath'] === 'string' ? record['scrcpyServerPath'].trim() : '',
    scrcpyServerVersion:
      typeof record['scrcpyServerVersion'] === 'string' ? record['scrcpyServerVersion'].trim() : '',
    maxSize,
    videoBitRate: clampNumber(
      record['videoBitRate'],
      spec.videoBitRate.default,
      spec.videoBitRate.minimum,
      spec.videoBitRate.maximum,
      { integer: true },
    ),
    maxFps: clampNumber(record['maxFps'], spec.maxFps.default, spec.maxFps.minimum, spec.maxFps.maximum, {
      integer: true,
    }),
    idleMinutes: clampNumber(
      record['idleMinutes'],
      spec.idleMinutes.default,
      spec.idleMinutes.minimum,
      spec.idleMinutes.maximum,
      { integer: true },
    ),
    stayAwake: typeof record['stayAwake'] === 'boolean' ? record['stayAwake'] : spec.stayAwake.default,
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

export type AndroidSessionState = PluginMediaState;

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

export interface AndroidStatus extends PluginMediaStatus {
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

export type {
  AndroidInputAction,
  AndroidInputContext,
  AndroidInputEvent,
  AndroidInputType,
  AndroidKeyInput,
  AndroidNavAction,
  AndroidNavInput,
  AndroidScrollInput,
  AndroidSwipeInput,
  AndroidTapInput,
  AndroidTouchInput,
} from './input-specs.ts';
export {
  ANDROID_INPUT_TIMING,
  ANDROID_INPUT_TYPES,
  androidInputEnvelopeSchema,
  applyAndroidInput,
  encodeAndroidInput,
  INPUT_SPECS,
  parseAndroidInput,
} from './input-specs.ts';

export const ANDROID_CLIENT_TIMING = {
  statusPollMs: 2_500,
  moveThrottleMs: 25,
  streamIdleDelayMs: 1_200,
  streamErrorDelayMs: 1_500,
} as const;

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
