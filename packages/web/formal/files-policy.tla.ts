/**
 * DIRECT — exercises `packages/web/src/server/files/files-policy.ts`
 * (`sanitizeRelPath`, `resolveWithinRoot`, `isPathInside`,
 * `resolveWithinAnyRoot`).
 *
 * State: `raw` request path from a bounded representative set; fixed root.
 * Bounds: 12 raw path literals; root `/workspace`; POSIX and Windows (`win32`)
 * path shapes plus explicit allowed-root sets.
 * No constraints or symmetry reductions.
 * Properties: accepted paths are normalized relatives; traversal, absolute,
 * drive, UNC, percent, NUL rejected; resolved paths stay within root; platform
 * containment treats both `/` and `\` separator roots correctly, rejects
 * sibling prefixes/cross-drive/traversal escapes, and `resolveWithinAnyRoot`
 * accepts only configured roots (including suffix-lookalike rejection).
 * Exclusions: filesystem stat/read, download size streaming.
 */
import { win32 } from 'node:path';
import {
  isPathInside,
  resolveWithinAnyRoot,
  resolveWithinRoot,
  sanitizeRelPath,
} from '../src/server/files/files-policy.ts';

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

export const platformContainmentShapes = () => {
  const posix =
    resolveWithinRoot('/workspace/root', 'src/app.ts') === '/workspace/root/src/app.ts' &&
    resolveWithinRoot('/workspace/root', '') === '/workspace/root' &&
    resolveWithinRoot('/workspace/root', '../escape') === null &&
    resolveWithinRoot('/workspace/root', '/etc/passwd') === null &&
    isPathInside('/workspace/root', '/workspace/root') &&
    isPathInside('/workspace/root', '/workspace/root/src/app.ts') &&
    !isPathInside('/workspace/root', '/workspace/root2/app.ts') &&
    !isPathInside('/workspace/root', '/workspace');
  const windows =
    resolveWithinRoot('C:\\workspace\\root', 'src/app.ts', win32) === 'C:\\workspace\\root\\src\\app.ts' &&
    resolveWithinRoot('C:\\workspace\\root', '..\\escape', win32) === null &&
    resolveWithinRoot('C:\\workspace\\root', 'D:/other', win32) === null &&
    isPathInside('C:\\workspace\\root', 'C:\\workspace\\root\\src\\app.ts', win32) &&
    isPathInside('C:\\', 'C:\\secret.txt', win32) &&
    !isPathInside('C:\\workspace\\root', 'C:\\workspace\\root2\\app.ts', win32) &&
    !isPathInside('C:\\workspace\\root', 'D:\\secret.txt', win32);
  return posix && windows;
};

export const explicitRootsContainment = () => {
  const posixRoots = ['/work/state/attachments', '/work/project/.ansambel/attachments'];
  const windowsRoots = ['C:\\work\\state\\attachments', 'C:\\work\\project\\.ansambel\\attachments'];
  return (
    resolveWithinAnyRoot(posixRoots, '/work/state/attachments/att_1-a.png') ===
      '/work/state/attachments/att_1-a.png' &&
    resolveWithinAnyRoot(posixRoots, '/work/project/.ansambel/attachments/att_1-a.png') ===
      '/work/project/.ansambel/attachments/att_1-a.png' &&
    resolveWithinAnyRoot(posixRoots, '/tmp/x/.ansambel/attachments/att_1.png') === null &&
    resolveWithinAnyRoot(posixRoots, '/work/state/attachments2/a.png') === null &&
    resolveWithinAnyRoot(posixRoots, '/work/state/attachments/../secret.txt') === null &&
    resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments\\att_1-a.png', win32) ===
      'C:\\work\\state\\attachments\\att_1-a.png' &&
    resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments2\\a.png', win32) === null &&
    resolveWithinAnyRoot(windowsRoots, 'D:\\temp\\.ansambel\\attachments\\att_1.png', win32) === null &&
    resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments\\..\\secret.txt', win32) === null
  );
};
