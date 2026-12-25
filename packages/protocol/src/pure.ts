/** Pure, dependency-free helpers shared by every package: zero I/O and zero state. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Parse JSON, returning `undefined` for non-strings and malformed input. */
export function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}
/** Escape RegExp metacharacters so a string matches literally in `new RegExp`. */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/** 32-bit FNV-1a hash of a string's UTF-16 code units, as an unsigned integer. */
export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
/** Lowercase, zero-padded 8-hex-digit 32-bit FNV-1a digest. */
export function fnv1a32Hex(value: string): string {
  return fnv1a32(value).toString(16).padStart(8, '0');
}
