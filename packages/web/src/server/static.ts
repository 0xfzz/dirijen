/**
 * Static assets for the chat UI.
 *
 * `public/` only, `GET`/`HEAD` only. Both the requested path and its canonical
 * target must stay inside the canonical root: a symlink is allowed only when it
 * does not escape that root.
 */

import { relative, resolve } from 'node:path';
import { type FileStat, type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { assetMimeTypeFor } from '@dirijen/web-sdk';
import { isPathInside } from './files/fs-safety.ts';
import { compressBytes } from './http-compression.ts';
import {
  bodyBytes,
  isCompressibleMime,
  negotiateEncoding as negotiateHttpEncoding,
  STATIC_COMPRESS_MIN_BYTES,
} from './http-response.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';

type AcceptedEncoding = 'br' | 'gzip' | 'identity';

interface CachedAsset {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly encoding: AcceptedEncoding;
}

const CACHE_MAX_ASSET_BYTES = 2 * 1024 * 1024;
const CACHE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 64;

// Only content-addressed surfaces are immutable: icons live at stable URLs
// and must revalidate (`no-cache` + ETag) so an icon-only change is seen.
const IMMUTABLE_PREFIXES = ['/chunks/'] as const;

/** Suffix of the precompressed build artifact for an encoding variant. */
const PRECOMPRESSED_SUFFIX: Record<Exclude<AcceptedEncoding, 'identity'>, string> = {
  br: '.br',
  gzip: '.gz',
};

function negotiateEncoding(req: Request, mime: string, size: number): AcceptedEncoding {
  return negotiateHttpEncoding(req.headers.get('accept-encoding'), {
    size,
    minBytes: STATIC_COMPRESS_MIN_BYTES,
    mime,
    requireCompressibleMime: true,
  });
}

/**
 * ETag for a file, shared across its encoding variants: the validator is
 * weak, and br/gzip/identity bytes of the same file are semantically
 * equivalent representations (RFC 9110 §8.8.3), so one ETag is correct and
 * keeps revalidation working when Accept-Encoding varies between requests.
 */
function variantEtagFor(info: FileStat, _encoding: AcceptedEncoding): string {
  return weakEtagFor(info);
}

function cacheControlFor(decodedPath: string, versioned = false): string {
  // `?v=<content-hash>` (added by build.mjs to the shell HTML and its direct
  // assets, e.g. `/app.js?v=…`) makes the full URL content-addressed: the
  // browser caches per URL including the query, so a new build changes the
  // URL and old responses are never reused. Serving those immutable removes a
  // revalidation RTT from every warm reload.
  if (versioned) return 'public, max-age=31536000, immutable';
  for (const prefix of IMMUTABLE_PREFIXES) {
    if (decodedPath.startsWith(prefix)) {
      return 'public, max-age=31536000, immutable';
    }
  }
  return 'no-cache';
}

function weakEtagFor(info: FileStat): string {
  return `W/"${info.size.toString(16)}-${Math.trunc(info.mtimeMs).toString(16)}"`;
}

function matchesIfNoneMatch(header: string | null, etag: string): boolean {
  if (header === null || header === '') return false;
  const trimmed = header.trim();
  if (trimmed === '*') return true;
  if (trimmed === etag) return true;
  const parts = trimmed.split(',');
  for (const part of parts) {
    const candidate = part.trim();
    if (candidate === etag || candidate === etag.slice(2)) return true;
  }
  return false;
}

async function compressAsset(raw: Buffer, encoding: AcceptedEncoding): Promise<Uint8Array> {
  return compressBytes(raw, encoding);
}

export interface BunFileGlobal {
  file(path: string): Blob;
}

export interface StaticFetchOptions {
  readonly bun?: BunFileGlobal | null;
  /** Injectable filesystem port; defaults to the platform Node/Bun binding. */
  readonly fs?: FileSystem;
}

/**
 * Web-Standard static asset handler for `public/`.
 *
 * @param root absolute path of the directory to serve
 * @returns a handler returning `Response` when matched, or `null` otherwise
 */
export function createStaticFetch(root: string, options: StaticFetchOptions = {}) {
  const base = resolve(root);
  const fs = options.fs ?? nodeFileSystem;
  const bun = options.bun === undefined ? (globalThis as { Bun?: BunFileGlobal }).Bun : options.bun;
  const hasBunFile = Boolean(bun && typeof bun.file === 'function');
  const cache = new Map<string, CachedAsset>();
  let cachedBytesTotal = 0;

  const setCached = (key: string, value: CachedAsset): void => {
    const existing = cache.get(key);
    if (existing) {
      cachedBytesTotal -= existing.bytes.byteLength;
      cache.delete(key);
    }
    while (
      (cache.size >= CACHE_MAX_ENTRIES ||
        cachedBytesTotal + value.bytes.byteLength > CACHE_MAX_TOTAL_BYTES) &&
      cache.size > 0
    ) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldest) cachedBytesTotal -= oldest.bytes.byteLength;
    }
    cache.set(key, value);
    cachedBytesTotal += value.bytes.byteLength;
  };

  return async function serve(req: Request, pathname: string): Promise<Response | null> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return null;

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    if (decoded.includes('\0')) return null;

    const target = resolve(base, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);
    if (!isPathInside(base, target)) return null;

    // A lexical prefix check cannot contain symlinks. Resolve the configured root
    // and each file (including compressed siblings) through the injected fs port
    // before any metadata/cache/read decision. This also allows safe, in-root links.
    let canonicalBase: string;
    try {
      canonicalBase = await fs.realpath(base);
    } catch {
      return null;
    }
    const containedFileInfo = async (
      candidate: string,
    ): Promise<{ filePath: string; info: FileStat } | null> => {
      try {
        const filePath = await fs.realpath(candidate);
        if (!isPathInside(canonicalBase, filePath)) return null;
        return { filePath, info: await fs.stat(filePath) };
      } catch {
        return null;
      }
    };

    const located = await containedFileInfo(target);
    if (!located) return null;
    let { filePath, info } = located;
    if (info.isDirectory()) {
      const index = await containedFileInfo(resolve(filePath, 'index.html'));
      if (!index) return null;
      filePath = index.filePath;
      info = index.info;
    }
    // In particular, never open a FIFO or device merely because its metadata
    // happened to match a cached file.
    if (!info.isFile()) return null;

    const mime = assetMimeTypeFor(filePath);
    const canonicalRelPath = `/${relative(canonicalBase, filePath).replaceAll('\\', '/')}`;
    const versioned = new URL(req.url, 'http://localhost').searchParams.has('v');
    const cacheControl = cacheControlFor(canonicalRelPath, versioned);
    const compressible = isCompressibleMime(mime);

    // Encoding resolution: a precompressed build sibling (`.br`/`.gz` written
    // by `build.mjs`) wins and is streamed zero-copy at ANY size — the build
    // precompresses the shell and `/chunks/` JS/worker assets up
    // to its 32 MB cap, so the large viewer payloads have siblings and never
    // reach the identity path below. Without a sibling, small assets fall
    // back to the bounded runtime compression cache, and the remaining large
    // assets are served as identity (deliberately no runtime compression of
    // multi-MB bodies on the request path).
    const preferred = negotiateEncoding(req, mime, info.size);
    const siblingPath = preferred === 'identity' ? null : `${filePath}${PRECOMPRESSED_SUFFIX[preferred]}`;
    const siblingFile = siblingPath === null ? null : await containedFileInfo(siblingPath);
    const siblingInfo = siblingFile?.info ?? null;
    const hasSibling = siblingInfo?.isFile() === true;
    const encoding: AcceptedEncoding =
      preferred === 'identity' || (!hasSibling && info.size > CACHE_MAX_ASSET_BYTES) ? 'identity' : preferred;
    const etag = variantEtagFor(info, encoding);

    if (matchesIfNoneMatch(req.headers.get('if-none-match'), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ...SECURITY_RESPONSE_HEADERS,
          etag,
          'cache-control': cacheControl,
          vary: 'Accept-Encoding',
        },
      });
    }

    if (hasSibling && siblingFile !== null && siblingInfo !== null) {
      const headers: Record<string, string> = {
        ...SECURITY_RESPONSE_HEADERS,
        'content-type': mime,
        'content-length': String(siblingInfo.size),
        'content-encoding': encoding,
        'cache-control': cacheControl,
        etag,
        vary: 'Accept-Encoding',
      };
      if (req.method === 'HEAD') return new Response(null, { status: 200, headers });
      if (hasBunFile && bun) {
        return new Response(bun.file(siblingFile.filePath), { status: 200, headers });
      }
      try {
        const data = await fs.readFile(siblingFile.filePath);
        return new Response(bodyBytes(data), { status: 200, headers });
      } catch {
        return null;
      }
    }

    if (info.size <= CACHE_MAX_ASSET_BYTES) {
      const cacheKey = `${filePath}|${info.size}|${Math.trunc(info.mtimeMs)}|${encoding}`;
      let entry = cache.get(cacheKey);
      if (entry) {
        cache.delete(cacheKey);
        cache.set(cacheKey, entry);
      } else {
        let raw: Buffer;
        try {
          raw = Buffer.from(await fs.readFile(filePath));
        } catch {
          return null;
        }
        entry = {
          bytes: bodyBytes(await compressAsset(raw, encoding)),
          encoding,
        };
        setCached(cacheKey, entry);
      }

      const headers: Record<string, string> = {
        ...SECURITY_RESPONSE_HEADERS,
        'content-type': mime,
        'content-length': String(entry.bytes.byteLength),
        'cache-control': cacheControl,
        etag,
        ...(compressible ? { vary: 'Accept-Encoding' } : {}),
        ...(entry.encoding !== 'identity' ? { 'content-encoding': entry.encoding } : {}),
      };
      return new Response(req.method === 'HEAD' ? null : entry.bytes, {
        status: 200,
        headers,
      });
    }

    // Large uncached assets (> 2 MB, e.g. heavy WASM/PDF worker payloads): stream zero-copy via Bun.file when available.
    const headers: Record<string, string> = {
      ...SECURITY_RESPONSE_HEADERS,
      'content-type': mime,
      'content-length': String(info.size),
      'cache-control': cacheControl,
      etag,
      ...(compressible ? { vary: 'Accept-Encoding' } : {}),
    };
    if (req.method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }

    if (hasBunFile && bun) {
      return new Response(bun.file(filePath), { status: 200, headers });
    }

    try {
      const data = await fs.readFile(filePath);
      return new Response(bodyBytes(data), { status: 200, headers });
    } catch {
      return null;
    }
  };
}
