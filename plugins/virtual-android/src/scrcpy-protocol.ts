/**
 * Narrow, versioned scrcpy server protocol port.
 *
 * The supported 3.x and 4.x server majors share the same wire framing and
 * control-message layout; protocol selection stays explicit so a future major
 * can add an adapter without editing the session or routes.
 */
import { clamp } from '@dirijen/web-sdk';
import type { PluginHostFsPort } from '@dirijen/web-sdk/server';

export const SCRCPY_H264_CODEC_ID = 0x68323634; // 'h264'
export const SUPPORTED_SCRCPY_MAJORS = ['3', '4'] as const;

export interface ScrcpyVideoHeader {
  readonly codecId: number;
  readonly width: number;
  readonly height: number;
}

export interface ScrcpyFrameHeader {
  readonly pts: number;
  readonly size: number;
  readonly config: boolean;
  readonly keyFrame: boolean;
}

export interface ScrcpySessionHeader {
  readonly kind: 'session';
  readonly width: number;
  readonly height: number;
}

export type ScrcpyRecordHeader = ScrcpySessionHeader | ({ readonly kind: 'frame' } & ScrcpyFrameHeader);

export const ANDROID_KEY_ACTION = { down: 0, up: 1 } as const;
export const ANDROID_MOTION_ACTION = { down: 0, up: 1, move: 2 } as const;
export const ANDROID_MOTION_BUTTON = { none: 0, primary: 1 } as const;
export const ANDROID_KEYCODE = {
  home: 3,
  back: 4,
  phone: 5,
  volumeUp: 24,
  volumeDown: 25,
  power: 26,
  tab: 61,
  space: 62,
  enter: 66,
  backspace: 67,
  moveHome: 122,
  moveEnd: 123,
  arrowUp: 19,
  arrowDown: 20,
  arrowLeft: 21,
  arrowRight: 22,
  delete: 112,
  pageUp: 92,
  pageDown: 93,
  escape: 111,
  appSwitch: 187,
  a: 29,
  z: 54,
  zero: 7,
  nine: 16,
} as const;

export interface ScrcpyProtocol {
  readonly version: string;
  /** Bytes following the 64-byte device name before the first video packet. */
  readonly videoHeaderBytes: number;
  parseVideoHeader(buffer: Uint8Array): ScrcpyVideoHeader;
  /** Parse either a version 4 session/resolution update or a video frame header. */
  parseRecordHeader(buffer: Uint8Array): ScrcpyRecordHeader;
  parseFrameHeader(buffer: Uint8Array): ScrcpyFrameHeader;
  encodeInjectKeycode(input: {
    readonly action: number;
    readonly keycode: number;
    readonly repeat?: number | undefined;
    readonly metastate?: number | undefined;
  }): Uint8Array;
  encodeInjectText(text: string): Uint8Array;
  encodeInjectTouch(input: {
    readonly action: number;
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
    readonly screenWidth: number;
    readonly screenHeight: number;
    readonly pressure: number;
    readonly actionButton: number;
    readonly buttons: number;
  }): Uint8Array;
  encodeInjectScroll(input: {
    readonly x: number;
    readonly y: number;
    readonly screenWidth: number;
    readonly screenHeight: number;
    readonly hscroll: number;
    readonly vscroll: number;
    readonly buttons: number;
  }): Uint8Array;
  encodeBackOrScreenOn(action: number): Uint8Array;
  encodeResetVideo(): Uint8Array;
}

function writePosition(
  view: DataView,
  offset: number,
  input: { x: number; y: number; screenWidth: number; screenHeight: number },
): void {
  view.setInt32(offset, Math.round(input.x), false);
  view.setInt32(offset + 4, Math.round(input.y), false);
  view.setUint16(offset + 8, clamp(Math.round(input.screenWidth), 0, 65535), false);
  view.setUint16(offset + 10, clamp(Math.round(input.screenHeight), 0, 65535), false);
}

function floatToU16Fixed(value: number): number {
  return Math.round(clamp(value, 0, 1) * 0xffff);
}

function floatToI16Fixed(value: number): number {
  return Math.round(clamp(value, -1, 1) * 0x7fff);
}

function encodeUtf8Bounded(text: string, maxBytes: number): Uint8Array {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= maxBytes) return encoded;
  return encoded.subarray(0, maxBytes);
}

function createProtocol(version: string): ScrcpyProtocol {
  const majorFour = version.startsWith('4.');
  const configFlag = majorFour ? 1n << 62n : 1n << 63n;
  const keyFrameFlag = majorFour ? 1n << 61n : 1n << 62n;
  const ptsMask = majorFour ? (1n << 61n) - 1n : (1n << 62n) - 1n;

  const parseRecordHeader = (buffer: Uint8Array): ScrcpyRecordHeader => {
    if (buffer.length < 12) throw new Error('scrcpy stream header is truncated.');
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    if (majorFour && (view.getUint32(0, false) & 0x80000000) !== 0) {
      return {
        kind: 'session',
        width: view.getUint32(4, false),
        height: view.getUint32(8, false),
      };
    }
    const flags = view.getBigInt64(0, false);
    const size = view.getUint32(8, false);
    return {
      kind: 'frame',
      pts: Number(flags & ptsMask),
      size,
      config: (flags & configFlag) !== 0n,
      keyFrame: (flags & keyFrameFlag) !== 0n,
    };
  };

  return {
    version,
    videoHeaderBytes: majorFour ? 16 : 12,
    parseVideoHeader(buffer) {
      if (majorFour) {
        if (buffer.length < 16) throw new Error('scrcpy video header is truncated.');
        const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        if ((view.getUint32(4, false) & 0x80000000) === 0) {
          throw new Error('scrcpy video header is missing session metadata.');
        }
        return {
          codecId: view.getUint32(0, false),
          width: view.getUint32(8, false),
          height: view.getUint32(12, false),
        };
      }
      if (buffer.length < 12) throw new Error('scrcpy video header is truncated.');
      const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
      return {
        codecId: view.getUint32(0, false),
        width: view.getUint32(4, false),
        height: view.getUint32(8, false),
      };
    },
    parseRecordHeader,
    parseFrameHeader(buffer) {
      const record = parseRecordHeader(buffer);
      if (record.kind === 'session') {
        throw new Error('scrcpy session metadata is not a video frame header.');
      }
      return {
        pts: record.pts,
        size: record.size,
        config: record.config,
        keyFrame: record.keyFrame,
      };
    },

    encodeInjectKeycode(input) {
      const bytes = new Uint8Array(14);
      const view = new DataView(bytes.buffer);
      bytes[0] = 0;
      bytes[1] = input.action & 0xff;
      view.setUint32(2, input.keycode >>> 0, false);
      view.setUint32(6, (input.repeat ?? 0) >>> 0, false);
      view.setUint32(10, (input.metastate ?? 0) >>> 0, false);
      return bytes;
    },
    encodeInjectText(text) {
      const encoded = encodeUtf8Bounded(text, 300);
      const bytes = new Uint8Array(1 + 4 + encoded.length);
      const view = new DataView(bytes.buffer);
      bytes[0] = 1;
      view.setUint32(1, encoded.length, false);
      bytes.set(encoded, 5);
      return bytes;
    },
    encodeInjectTouch(input) {
      const bytes = new Uint8Array(32);
      const view = new DataView(bytes.buffer);
      bytes[0] = 2;
      bytes[1] = input.action & 0xff;
      view.setBigInt64(2, BigInt.asIntN(64, BigInt(input.pointerId)), false);
      writePosition(view, 10, input);
      view.setUint16(22, floatToU16Fixed(input.pressure), false);
      view.setUint32(24, input.actionButton >>> 0, false);
      view.setUint32(28, input.buttons >>> 0, false);
      return bytes;
    },
    encodeInjectScroll(input) {
      const bytes = new Uint8Array(21);
      const view = new DataView(bytes.buffer);
      bytes[0] = 3;
      writePosition(view, 1, input);
      view.setInt16(13, floatToI16Fixed(input.hscroll), false);
      view.setInt16(15, floatToI16Fixed(input.vscroll), false);
      view.setUint32(17, input.buttons >>> 0, false);
      return bytes;
    },
    encodeBackOrScreenOn(action) {
      return new Uint8Array([4, action & 0xff]);
    },
    encodeResetVideo() {
      return new Uint8Array([17]);
    },
  };
}

const PROTOCOLS: ReadonlyMap<string, ScrcpyProtocol> = new Map(
  SUPPORTED_SCRCPY_MAJORS.map((major) => [major, createProtocol(`${major}.x`)]),
);

/** Resolve a protocol adapter, rejecting versions outside the pinned majors. */
export function resolveScrcpyProtocol(version: string): ScrcpyProtocol {
  const trimmed = version.trim();
  const major = trimmed.split('.')[0] ?? '';
  const protocol = PROTOCOLS.get(major);
  if (protocol === undefined) {
    throw new Error(
      `Unsupported scrcpy server protocol version '${trimmed || '(empty)'}'. Supported majors: ${SUPPORTED_SCRCPY_MAJORS.join(', ')}.`,
    );
  }
  return { ...protocol, version: trimmed };
}

/**
 * Read the server version embedded in scrcpy-server's compiled mismatch message.
 * Returns null when the artifact does not expose a recognizable version.
 */
export async function detectScrcpyServerVersion(
  fs: Pick<PluginHostFsPort, 'readTextFile'>,
  serverPath: string,
): Promise<string | null> {
  const text = await fs.readTextFile(serverPath, 'latin1');
  const match = /The server version \(([^)]+)\) does not match/.exec(text);
  const version = match?.[1]?.trim();
  if (version !== undefined && /^\d+\.\d+(?:\.\d+)?$/.test(version)) return version;
  const fallback = /scrcpy-server[^\d]{0,24}(\d+\.\d+(?:\.\d+)?)/i.exec(text);
  return fallback?.[1] ?? null;
}

export function androidKeycodeForName(key: string): number | undefined {
  const normalized = key.trim();
  if (normalized === '') return undefined;
  const lower = normalized.toLowerCase();
  const named: Readonly<Record<string, number>> = {
    home: ANDROID_KEYCODE.home,
    back: ANDROID_KEYCODE.back,
    power: ANDROID_KEYCODE.power,
    tab: ANDROID_KEYCODE.tab,
    ' ': ANDROID_KEYCODE.space,
    space: ANDROID_KEYCODE.space,
    enter: ANDROID_KEYCODE.enter,
    backspace: ANDROID_KEYCODE.backspace,
    delete: ANDROID_KEYCODE.delete,
    escape: ANDROID_KEYCODE.escape,
    arrowup: ANDROID_KEYCODE.arrowUp,
    arrowdown: ANDROID_KEYCODE.arrowDown,
    arrowleft: ANDROID_KEYCODE.arrowLeft,
    arrowright: ANDROID_KEYCODE.arrowRight,
    pageup: ANDROID_KEYCODE.pageUp,
    pagedown: ANDROID_KEYCODE.pageDown,
    movehome: ANDROID_KEYCODE.moveHome,
    moveend: ANDROID_KEYCODE.moveEnd,
  };
  const namedKey = named[lower];
  if (namedKey !== undefined) return namedKey;
  if (/^[a-z]$/.test(lower)) return ANDROID_KEYCODE.a + (lower.charCodeAt(0) - 'a'.charCodeAt(0));
  if (/^[0-9]$/.test(lower)) return ANDROID_KEYCODE.zero + (lower.charCodeAt(0) - '0'.charCodeAt(0));
  if (normalized === 'F1') return 131;
  if (/^F([2-9]|1[0-2])$/.test(normalized)) {
    return 131 + Number(normalized.slice(1)) - 1;
  }
  return undefined;
}

export function androidMetastate(modifiers: {
  readonly shift?: boolean | undefined;
  readonly alt?: boolean | undefined;
  readonly control?: boolean | undefined;
  readonly meta?: boolean | undefined;
}): number {
  let state = 0;
  if (modifiers.shift === true) state |= 1 | 64; // SHIFT_ON | SHIFT_LEFT_ON
  if (modifiers.alt === true) state |= 2 | 16; // ALT_ON | ALT_LEFT_ON
  if (modifiers.control === true) state |= 4096 | 8192; // CTRL_ON | CTRL_LEFT_ON
  if (modifiers.meta === true) state |= 65536 | 131072; // META_ON | META_LEFT_ON
  return state;
}

export function androidNavigationKeycode(action: 'back' | 'home' | 'app-switch' | 'power'): number {
  switch (action) {
    case 'back':
      return ANDROID_KEYCODE.back;
    case 'home':
      return ANDROID_KEYCODE.home;
    case 'app-switch':
      return ANDROID_KEYCODE.appSwitch;
    case 'power':
      return ANDROID_KEYCODE.power;
  }
}
