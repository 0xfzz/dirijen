/**
 * Shared filesystem containment and bounded no-follow file-reading primitives.
 *
 * Used by both `files.ts` (session file explorer / download) and
 * `git-panel.ts` (git blob / diff target validation).
 */

import { sep } from 'node:path';
import { constants, type FileHandlePort, type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';

export type SafeOpenErrorCode = 'symlink' | 'permission' | 'not_found' | 'not_file';

export type BoundedFileResult =
  | { readonly ok: true; readonly buffer: Buffer; readonly size: number; readonly mtimeMs: number }
  | { readonly ok: false; readonly code: SafeOpenErrorCode; readonly message: string };

/** Check whether `candidateReal` is equal to or strictly inside `rootReal`. */
export function isPathInside(rootReal: string, candidateReal: string): boolean {
  return candidateReal === rootReal || candidateReal.startsWith(rootReal + sep);
}

/**
 * Validate a relative `/` subpath against traversal, backslashes, NUL bytes,
 * and optional forbidden segments (e.g. `.git`). Returns normalized segments, or
 * `null` when malformed.
 */
export function splitSafeSubpath(
  rel: string,
  options?: { readonly allowEmpty?: boolean; readonly forbidSegments?: ReadonlySet<string> },
): string[] | null {
  if (rel.includes('\0') || rel.includes('\\')) return null;
  if (rel === '') return (options?.allowEmpty ?? true) ? [] : null;
  if (rel.startsWith('/') || rel.endsWith('/')) return null;

  const segments = rel.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return null;
    if (options?.forbidSegments?.has(seg)) return null;
  }
  return segments;
}

/**
 * Open a regular file without following a final symlink (`O_NOFOLLOW`) and map
 * OS open/stat errors to consistent safety failure codes.
 */
export async function openSafeRegularFile(
  absPath: string,
  openFn: FileSystem['open'] = nodeFileSystem.open,
): Promise<
  | { readonly ok: true; readonly handle: FileHandlePort; readonly size: number; readonly mtimeMs: number }
  | { readonly ok: false; readonly code: SafeOpenErrorCode; readonly message: string }
> {
  let handle: FileHandlePort;
  try {
    handle = await openFn(absPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') return { ok: false, code: 'symlink', message: 'symbolic links are not supported' };
    if (code === 'EACCES') return { ok: false, code: 'permission', message: 'permission denied' };
    return { ok: false, code: 'not_found', message: 'file could not be opened' };
  }

  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      await handle.close();
      return { ok: false, code: 'not_file', message: 'not a regular file' };
    }
    return { ok: true, handle, size: stats.size, mtimeMs: stats.mtimeMs };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/**
 * Read up to `maxBytes` (or `maxBytes + 1` when `probeOverflow` is set) bytes
 * from `absPath` without following symlinks and without loading arbitrarily
 * large files into memory.
 */
export async function readBoundedFile(
  absPath: string,
  maxBytes: number,
  options?: { readonly probeOverflow?: boolean },
  fs: FileSystem = nodeFileSystem,
): Promise<BoundedFileResult> {
  const opened = await openSafeRegularFile(absPath, fs.open);
  if (!opened.ok) return opened;

  const cap = options?.probeOverflow ? maxBytes + 1 : maxBytes;
  const length = Math.min(opened.size, cap);
  const buffer = Buffer.alloc(length);
  try {
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await opened.handle.read(buffer, offset, length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return {
      ok: true,
      buffer: offset === length ? buffer : buffer.subarray(0, offset),
      size: opened.size,
      mtimeMs: opened.mtimeMs,
    };
  } finally {
    await opened.handle.close().catch(() => {});
  }
}
