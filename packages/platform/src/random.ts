/**
 * Randomness helpers behind `@dirijen/platform` so hosts/plugins avoid calling
 * `node:crypto` or `Math.random` directly. Values are cryptographically random.
 */
import { randomBytes, randomUUID } from 'node:crypto';

/** Generate a collision-free UUID v4 identifier. */
export function randomId(): string {
  return randomUUID();
}

/** Generate `byteLength` random bytes as lowercase hex (default 4 bytes / 8 chars). */
export function randomHex(byteLength = 4): string {
  return randomBytes(byteLength).toString('hex');
}

/** Generate `byteLength` random bytes as base64url (default 24 bytes). */
export function randomToken(byteLength = 24): string {
  return randomBytes(byteLength).toString('base64url');
}
