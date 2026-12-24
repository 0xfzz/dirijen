/**
 * DIRECT — exercises `packages/web/src/server/files/files-policy.ts`
 * (`sanitizeRelPath`, `resolveWithinRoot`).
 *
 * State: `raw` request path from a bounded representative set; fixed root.
 * Bounds: 10 raw path literals; root `/workspace`.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem stat/read, download size streaming.
 */
import { resolveWithinRoot, sanitizeRelPath } from '../src/server/files/files-policy.ts';

type RawPath =
  | ''
  | '.'
  | 'a/b'
  | './a/./b'
  | 'a//b'
  | 'a/../b'
  | '..'
  | '/etc/passwd'
  | 'a%20b'
  | 'a\0b'
  | 'C:/windows'
  | 'a\\b';

let raw: RawPath = '';

export const chooseRaw = (next: RawPath) => {
  raw = next;
};

const rawPath = (value: RawPath): string => value;

export const acceptedPathsAreNormalizedRelatives = () => {
  const result = sanitizeRelPath(rawPath(raw));
  if (!result.ok) return true;
  if (result.rel.startsWith('/') || result.rel.includes('%') || result.rel.includes('\0')) return false;
  const segments = result.rel.split('/');
  for (const segment of segments) {
    if (segment === '..' || segment === '.') return false;
  }
  return true;
};

export const traversalAndAbsolutePathsRejected = () => {
  const result = sanitizeRelPath(rawPath(raw));
  if (
    raw === 'a/../b' ||
    raw === '..' ||
    raw === '/etc/passwd' ||
    raw === 'C:/windows' ||
    raw === 'a%20b' ||
    raw === 'a\0b'
  ) {
    return !result.ok;
  }
  return true;
};

export const resolvedPathStaysWithinRoot = () => {
  const result = sanitizeRelPath(rawPath(raw));
  if (!result.ok) return true;
  const resolved = resolveWithinRoot('/workspace', result.rel);
  if (resolved === null) return true;
  return resolved === '/workspace' || resolved.startsWith('/workspace/');
};
