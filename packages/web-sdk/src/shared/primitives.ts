/**
 * Small, dependency-free primitives shared by the host, browser runtime, and
 * plugins. Kept browser-safe so they can cross every boundary without pulling
 * in node built-ins.
 */

export { sleep } from '@dirijen/platform/sleep';
export { isRecord } from '@dirijen/protocol';

/** Clamp into `[min, max]`; non-finite values settle at `min`. */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Title-case a machine identifier (`foo_bar-baz` → `Foo Bar Baz`). */
export function formatIdentifierLabel(id: string): string {
  return id
    .trim()
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** 32-bit FNV-1a hash of a string as an unsigned integer (offset basis `0x811c9dc5`). */
export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic 8-hex-digit id fingerprint built from {@link fnv1a32}. */
export function fnv1a32Hex(value: string): string {
  return fnv1a32(value).toString(16).padStart(8, '0');
}
