/**
 * Session-scoped Files server: lists, reads and streams files inside a
 * session's project directory. Every request resolves the root from the
 * session id and re-validates the path server-side; symlink traversal is
 * rejected, reads are size-capped, and downloads honor Range for native media
 * while forcing attachment for HTML/SVG or unknown types.
 */

import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  SessionDirEntry,
  SessionFilesListData,
  SessionFilesSearchData,
  SessionFilesTextData,
} from '@dirijen/web-sdk';
import {
  classifyFile,
  MAX_DIR_ENTRIES,
  MAX_SEARCH_RESULTS,
  mimeTypeFor,
  TEXT_PREVIEW_MAX_BYTES,
} from '@dirijen/web-sdk';
import { contentDispositionFilename, isInlineSafeMediaType } from './content-disposition.ts';
import { DOWNLOAD_MAX_BYTES, resolveWithinRoot, sanitizeRelPath } from './files-policy.ts';
import { openSafeRegularFile, readBoundedFile } from './fs-safety.ts';

export type FileErrorCode =
  | 'bad_request'
  | 'unknown_session'
  | 'outside_root'
  | 'symlink'
  | 'not_found'
  | 'not_directory'
  | 'not_file'
  | 'permission'
  | 'too_large';

export interface FileFailure {
  ok: false;
  code: FileErrorCode;
  message: string;
}

export type FileResolution = { ok: true; abs: string } | FileFailure;

export interface FileDownload {
  status: number;
  headers: Record<string, string>;
  stream: ReadableStream<Uint8Array>;
  close(): Promise<void>;
}

export type FileDownloadResult = { ok: true; download: FileDownload } | FileFailure;

function failure(code: FileErrorCode, message: string): FileFailure {
  return { ok: false, code, message };
}

function isInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root.endsWith('/') ? root : `${root}/`);
}

async function resolveEntry(rootAbs: string, rel: string): Promise<FileResolution> {
  const sanctioned = sanitizeRelPath(rel);
  if (!sanctioned.ok) return failure('bad_request', sanctioned.error);

  let rootReal: string;
  try {
    rootReal = await realpath(rootAbs);
  } catch {
    return failure('unknown_session', 'project directory is unavailable');
  }

  if (sanctioned.rel === '') return { ok: true, abs: rootReal };

  const joined = resolveWithinRoot(rootReal, sanctioned.rel);
  if (joined === null) return failure('outside_root', 'path escapes the project directory');

  let parentReal: string;
  try {
    parentReal = await realpath(dirname(joined));
  } catch {
    return failure('not_found', 'path does not exist');
  }
  if (!isInside(rootReal, parentReal)) {
    return failure('outside_root', 'path escapes the project directory');
  }

  const abs = join(parentReal, basename(joined));
  try {
    if ((await lstat(abs)).isSymbolicLink()) {
      return failure('symlink', 'symbolic links are not supported');
    }
  } catch {
    return failure('not_found', 'path does not exist');
  }
  return { ok: true, abs };
}

export function statusForFileCode(code: FileErrorCode): number {
  switch (code) {
    case 'bad_request':
      return 400;
    case 'unknown_session':
    case 'not_found':
    case 'not_directory':
    case 'not_file':
      return 404;
    case 'permission':
    case 'symlink':
    case 'outside_root':
      return 403;
    case 'too_large':
      return 413;
  }
}

export async function listDirectory(
  rootAbs: string,
  rel: string,
  includeHidden: boolean,
): Promise<(SessionFilesListData & { ok: true }) | FileFailure> {
  const resolved = await resolveEntry(rootAbs, rel);
  if (!resolved.ok) return resolved;

  let dirents: Array<{ name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>;
  try {
    dirents = await readdir(resolved.abs, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') return failure('not_directory', 'not a directory');
    if (code === 'EACCES') return failure('permission', 'permission denied');
    return failure('not_found', 'directory could not be read');
  }

  const visible = dirents.filter((entry) => includeHidden || !entry.name.startsWith('.'));
  visible.sort((a, b) => {
    const aDir = a.isDirectory() ? 0 : 1;
    const bDir = b.isDirectory() ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  const entries: SessionDirEntry[] = [];
  for (const entry of visible.slice(0, MAX_DIR_ENTRIES)) {
    const entryPath = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      entries.push({ name: entry.name, path: entryPath, kind: 'symlink' });
      continue;
    }
    if (entry.isDirectory()) {
      entries.push({ name: entry.name, path: entryPath, kind: 'directory' });
      continue;
    }
    if (!entry.isFile()) {
      entries.push({ name: entry.name, path: entryPath, kind: 'other' });
      continue;
    }
    try {
      const stats = await lstat(join(resolved.abs, entry.name));
      entries.push({
        name: entry.name,
        path: entryPath,
        kind: 'file',
        fileKind: classifyFile(entry.name),
        size: stats.size,
        mtimeMs: stats.mtimeMs,
      });
    } catch {
      // Omit entries that vanished between readdir and lstat.
    }
  }

  return {
    ok: true,
    kind: 'directory',
    path: rel,
    entries,
    truncated: visible.length > MAX_DIR_ENTRIES,
    total: visible.length,
  };
}

export async function readText(
  rootAbs: string,
  rel: string,
): Promise<(SessionFilesTextData & { ok: true }) | FileFailure> {
  const resolved = await resolveEntry(rootAbs, rel);
  if (!resolved.ok) return resolved;
  const bytes = await readBoundedFile(resolved.abs, TEXT_PREVIEW_MAX_BYTES);
  if (!bytes.ok) return failure(bytes.code, bytes.message);

  const { buffer, size, mtimeMs } = bytes;
  const binary = buffer.includes(0);
  return {
    ok: true,
    kind: 'text',
    path: rel,
    fileKind: classifyFile(rel),
    text: buffer.toString('utf-8'),
    size,
    mtimeMs,
    truncated: size > TEXT_PREVIEW_MAX_BYTES,
    binary,
  };
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  'vendor',
  '.venv',
  '__pycache__',
]);

export async function searchPaths(
  rootAbs: string,
  query: string,
): Promise<(SessionFilesSearchData & { ok: true }) | FileFailure> {
  const trimmed = query.trim();
  if (trimmed === '') return failure('bad_request', 'a search query is required');

  const needle = trimmed.toLowerCase();
  const matches: Array<{ path: string; name: string }> = [];
  const stack: Array<{ dir: string; rel: string }> = [{ dir: rootAbs, rel: '' }];
  const MAX_VISIT = 5000;
  let visited = 0;

  while (stack.length > 0 && matches.length < MAX_SEARCH_RESULTS && visited < MAX_VISIT) {
    const current = stack.pop();
    if (current === undefined) break;
    let dirents: Array<{
      name: string;
      isDirectory(): boolean;
      isFile(): boolean;
      isSymbolicLink(): boolean;
    }>;
    try {
      dirents = await readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const subdirs: Array<{ dir: string; rel: string }> = [];
    for (const entry of dirents) {
      if (visited >= MAX_VISIT) break;
      visited += 1;
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const childRel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) subdirs.push({ dir: join(current.dir, entry.name), rel: childRel });
        continue;
      }
      if (
        entry.isFile() &&
        (entry.name.toLowerCase().includes(needle) || childRel.toLowerCase().includes(needle))
      ) {
        matches.push({ path: childRel, name: entry.name });
        if (matches.length >= MAX_SEARCH_RESULTS) break;
      }
    }
    for (let i = subdirs.length - 1; i >= 0; i -= 1) {
      const sub = subdirs[i];
      if (sub !== undefined) stack.push(sub);
    }
  }

  return {
    ok: true,
    kind: 'search',
    query: trimmed,
    matches,
    truncated: visited >= MAX_VISIT || matches.length >= MAX_SEARCH_RESULTS,
  };
}

interface ByteRange {
  start: number;
  end: number;
}

function parseSingleByteRange(header: string | undefined, size: number): ByteRange | null {
  if (header === undefined || size === 0) return null;
  const value = header.trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match) return null;
  const rawStart = match[1] ?? '';
  const rawEnd = match[2] ?? '';
  if (rawStart === '' && rawEnd === '') return null;

  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === '' ? size - 1 : Math.min(size - 1, Number(rawEnd));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) {
    return null;
  }
  return { start, end };
}

function attachmentName(rel: string): string {
  return contentDispositionFilename(basename(rel), 'download');
}

function forcesAttachment(mime: string | null): boolean {
  return !isInlineSafeMediaType(mime);
}

export async function openFileDownload(options: {
  root: string;
  path: string;
  attachment: boolean;
  range?: string | undefined;
}): Promise<FileDownloadResult> {
  const resolved = await resolveEntry(options.root, options.path);
  if (!resolved.ok) return resolved;

  const opened = await openSafeRegularFile(resolved.abs);
  if (!opened.ok) return failure(opened.code, opened.message);
  const { handle, size } = opened;

  try {
    if (size > DOWNLOAD_MAX_BYTES) {
      await handle.close();
      return failure('too_large', 'file is too large to preview or download');
    }

    const range = parseSingleByteRange(options.range, size);
    const mime = mimeTypeFor(options.path);
    const disposition = options.attachment || forcesAttachment(mime) ? 'attachment' : 'inline';
    const headers: Record<string, string> = {
      'content-type': mime ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      'content-disposition': `${disposition}; filename="${attachmentName(options.path)}"`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    };
    if (range === null) {
      headers['content-length'] = String(size);
    } else {
      headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['content-length'] = String(range.end - range.start + 1);
    }

    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => {
      closing ??= handle.close();
      return closing;
    };

    const STREAM_CHUNK_BYTES = 64 * 1024;
    let position = range?.start ?? 0;
    const endOffset = range?.end ?? size - 1;

    const stream =
      size === 0
        ? new ReadableStream<Uint8Array>({
            start(controller) {
              controller.close();
              void close().catch(() => {});
            },
          })
        : new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const remaining = endOffset - position + 1;
                if (remaining <= 0) {
                  controller.close();
                  await close();
                  return;
                }
                const toRead = Math.min(STREAM_CHUNK_BYTES, remaining);
                const chunk = new Uint8Array(toRead);
                const { bytesRead } = await handle.read(chunk, 0, toRead, position);
                if (bytesRead <= 0) {
                  controller.close();
                  await close();
                  return;
                }
                position += bytesRead;
                controller.enqueue(bytesRead === toRead ? chunk : chunk.subarray(0, bytesRead));
                if (position > endOffset) {
                  controller.close();
                  await close();
                }
              } catch (error) {
                await close().catch(() => {});
                controller.error(error);
              }
            },
            async cancel() {
              await close().catch(() => {});
            },
          });

    return {
      ok: true,
      download: {
        status: range === null ? 200 : 206,
        headers,
        stream,
        close,
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
