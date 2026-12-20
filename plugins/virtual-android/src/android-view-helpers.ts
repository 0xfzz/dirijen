export interface AndroidStreamMetadata {
  readonly serial: string;
  readonly deviceName: string;
  readonly model: string;
  readonly androidVersion: string;
  readonly width: number;
  readonly height: number;
}

export function hasH264Sps(bytes: Uint8Array): boolean {
  for (let index = 0; index + 4 < bytes.length; index += 1) {
    if (
      bytes[index] === 0 &&
      bytes[index + 1] === 0 &&
      (bytes[index + 2] === 1 || (bytes[index + 2] === 0 && bytes[index + 3] === 1)) &&
      (bytes[index + 2] === 1 ? bytes[index + 3] : bytes[index + 4]) === 0x67
    ) {
      return true;
    }
  }
  return false;
}

export function concatBytes(prefix: Uint8Array | null, payload: Uint8Array): Uint8Array {
  if (prefix === null || prefix.length === 0) return payload;
  const merged = new Uint8Array(prefix.length + payload.length);
  merged.set(prefix, 0);
  merged.set(payload, prefix.length);
  return merged;
}

export function mapCanvasPoint(
  canvas: HTMLCanvasElement,
  metadata: AndroidStreamMetadata,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = ((clientX - rect.left) / rect.width) * metadata.width;
  const y = ((clientY - rect.top) / rect.height) * metadata.height;
  return {
    x: Math.min(metadata.width - 1, Math.max(0, Math.round(x))),
    y: Math.min(metadata.height - 1, Math.max(0, Math.round(y))),
  };
}

export const HANDLED_KEYS = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'Escape',
  'Tab',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);
