/**
 * Hashing and module-relative path helpers used by bundled host resources.
 * Kept in the platform binding so domain packages stay free of `node:*`
 * imports (see `scripts/check-platform-boundary.ts`).
 */
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Lowercase hex SHA-256 of a string (UTF-8) or byte array. */
export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Resolve a filesystem path relative to a module URL (`import.meta.url`). */
export function moduleRelativePath(moduleUrl: string, ...segments: string[]): string {
  const base = dirname(fileURLToPath(moduleUrl));
  return resolvePath(base, ...segments);
}

function resolvePath(base: string, ...segments: string[]): string {
  return join(base, ...segments);
}
