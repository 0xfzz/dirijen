/**
 * Session-scoped Files server: lists, reads and streams files inside a
 * session's project directory. Every request resolves the root from the
 * session id and re-validates the path server-side; symlink traversal is
 * rejected, reads are size-capped, and downloads honor Range for native media
 * while forcing attachment for HTML/SVG or unknown types.
 */

import { basename, dirname, join } from 'node:path';
import { type FileEntry, type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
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
import { isPathInside, openSafeRegularFile, readBoundedFile } from './fs-safety.ts';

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
  /** Resolves once close() has settled (success or logged failure). */
  done: Promise<void>;
}

export type FileDownloadResult = { ok: true; download: FileDownload } | FileFailure;

function failure(code: FileErrorCode, message: string): FileFailure {
  return { ok: false, code, message };
}

async function resolveEntry(rootAbs: string, rel: string, fs: FileSystem): Promise<FileResolution> {
  const sanctioned = sanitizeRelPath(rel);
  if (!sanctioned.ok) return failure('bad_request', sanctioned.error);

  let rootReal: string;
  try {
    rootReal = await fs.realpath(rootAbs);
  } catch {
    return failure('unknown_session', 'project directory is unavailable');
  }

  if (sanctioned.rel === '') return { ok: true, abs: rootReal };

  const joined = resolveWithinRoot(rootReal, sanctioned.rel);
  if (joined === null) return failure('outside_root', 'path escapes the project directory');

  let parentReal: string;
  try {
    parentReal = await fs.realpath(dirname(joined));
  } catch {
    return failure('not_found', 'path does not exist');
  }
  if (!isPathInside(rootReal, parentReal)) {
    return failure('outside_root', 'path escapes the project directory');
  }

  const abs = join(parentReal, basename(joined));
  try {
    if ((await fs.lstat(abs)).isSymbolicLink()) {
      return failure('symlink', 'symbolic links are not supported');
    }
  } catch {
    return failure('not_found', 'path does not exist');
  }
  return { ok: true, abs };
}

const STATUS_BY_FILE_CODE: Readonly<Record<FileErrorCode, number>> = {
  bad_request: 400,
  unknown_session: 404,
  not_found: 404,
  not_directory: 404,
  not_file: 404,
  permission: 403,
  symlink: 403,
  outside_root: 403,
  too_large: 413,
};

export function statusForFileCode(code: FileErrorCode): number {
  return STATUS_BY_FILE_CODE[code];
}

export async function listDirectory(
  rootAbs: string,
  rel: string,
  includeHidden: boolean,
  fs: FileSystem = nodeFileSystem,
): Promise<(SessionFilesListData & { ok: true }) | FileFailure> {
  const resolved = await resolveEntry(rootAbs, rel, fs);
  if (!resolved.ok) return resolved;

  let dirents: FileEntry[];
  try {
    dirents = await fs.readdir(resolved.abs, { withFileTypes: true });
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
      const stats = await fs.lstat(join(resolved.abs, entry.name));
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
  fs: FileSystem = nodeFileSystem,
): Promise<(SessionFilesTextData & { ok: true }) | FileFailure> {
  const resolved = await resolveEntry(rootAbs, rel, fs);
  if (!resolved.ok) return resolved;
  const bytes = await readBoundedFile(resolved.abs, TEXT_PREVIEW_MAX_BYTES, undefined, fs);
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
  fs: FileSystem = nodeFileSystem,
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
    let dirents: FileEntry[];
    try {
      dirents = await fs.readdir(current.dir, { withFileTypes: true });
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

export async function openFileDownload(
  options: {
    root: string;
    path: string;
    attachment: boolean;
    range?: string | undefined;
    onCleanupError?: (error: unknown) => void;
  },
  fs: FileSystem = nodeFileSystem,
): Promise<FileDownloadResult> {
  const resolved = await resolveEntry(options.root, options.path, fs);
  if (!resolved.ok) return resolved;

  const opened = await openSafeRegularFile(resolved.abs, fs.open);
  if (!opened.ok) return failure(opened.code, opened.message);
  const { handle, size } = opened;
  const reportCleanupError =
    options.onCleanupError ??
    ((error: unknown) => {
      console.warn('[files] file handle cleanup failed:', error);
    });

  if (size > DOWNLOAD_MAX_BYTES) {
    try {
      await handle.close();
    } catch (cleanupError) {
      reportCleanupError(cleanupError);
    }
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
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  let reportedCloseError = false;
  const close = (): Promise<void> => {
    closing ??= Promise.resolve()
      .then(() => handle.close())
      .catch((error: unknown) => {
        if (!reportedCloseError) {
          reportedCloseError = true;
          reportCleanupError(error);
        }
        throw error;
      })
      .finally(() => {
        resolveDone();
      });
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
            void close().catch(() => undefined);
          },
        })
      : new ReadableStream<Uint8Array>(
          {
            async pull(controller) {
              try {
                const remaining = endOffset - position + 1;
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
                await close().catch(() => undefined);
                controller.error(error);
              }
            },
            async cancel() {
              await close();
            },
          },
          { highWaterMark: 0 },
        );

  return {
    ok: true,
    download: {
      status: range === null ? 200 : 206,
      headers,
      stream,
      close,
      done,
    },
  };
}
