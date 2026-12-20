/**
 * Static assets for the chat UI.
 *
 * `public/` only, `GET`/`HEAD` only, and the resolved path must stay inside the
 * root. The containment check is a guard, not a convention: the browser chooses
 * the URL, so a `..` segment must be impossible to smuggle through decoding.
 */

import { relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import { type FileStat, nodeFileSystem } from '@dirijen/platform/fs';
import { assetMimeTypeFor } from '@dirijen/web-sdk';
import { isPathInside } from './files/fs-safety.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';

type AcceptedEncoding = 'br' | 'gzip' | 'identity';

interface CachedAsset {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly encoding: AcceptedEncoding;
}

const COMPRESS_MIN_BYTES = 512;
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

function isCompressibleMime(mime: string): boolean {
  return (
    mime.startsWith('text/') ||
    mime.startsWith('application/javascript') ||
    mime.startsWith('application/json') ||
    mime.startsWith('application/wasm') ||
    mime.startsWith('application/manifest+json') ||
    mime.startsWith('image/svg+xml')
  );
}

function negotiateEncoding(req: Request, mime: string, size: number): AcceptedEncoding {
  if (size < COMPRESS_MIN_BYTES || !isCompressibleMime(mime)) {
    return 'identity';
  }
  const accept = req.headers.get('accept-encoding')?.toLowerCase() ?? '';
  if (accept.includes('br')) return 'br';
  if (accept.includes('gzip')) return 'gzip';
  return 'identity';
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

/**
 * View `bytes` over a plain `ArrayBuffer` (what `Response` bodies require)
 * without copying: `Buffer` results from zlib/`readFile` already have one,
 * this only re-types the view. Falls back to a copy for exotic backings.
 */
function bodyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return Uint8Array.from(bytes);
}

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

async function compressAsset(raw: Buffer, encoding: AcceptedEncoding): Promise<Uint8Array> {
  if (encoding === 'br') {
    return brotliCompressAsync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
    });
  }
  if (encoding === 'gzip') {
    return gzipAsync(raw, { level: 6 });
  }
  return raw;
}

interface BunFileGlobal {
  file(path: string): Blob;
}

/**
 * Web-Standard static asset handler for `public/`.
 *
 * @param root absolute path of the directory to serve
 * @returns a handler returning `Response` when matched, or `null` otherwise
 */
export function createStaticFetch(root: string, options: { readonly bun?: BunFileGlobal | null } = {}) {
  const base = resolve(root);
  const bun = options.bun === undefined ? (globalThis as { Bun?: BunFileGlobal }).Bun : options.bun;
  const hasBunFile = Boolean(bun && typeof bun.file === 'function');
  const cache = new Map<string, CachedAsset>();
  const siblingCache = new Map<string, FileStat | null>();
  let cachedBytesTotal = 0;

  const getSiblingInfo = async (siblingPath: string, info: FileStat): Promise<FileStat | null> => {
    const key = `${siblingPath}|${info.size}|${Math.trunc(info.mtimeMs)}`;
    const hit = siblingCache.get(key);
    if (hit !== undefined) {
      siblingCache.delete(key);
      siblingCache.set(key, hit);
      return hit;
    }
    const result = await nodeFileSystem.stat(siblingPath).catch(() => null);
    if (siblingCache.size >= 256) {
      const oldest = siblingCache.keys().next().value;
      if (oldest !== undefined) siblingCache.delete(oldest);
    }
    siblingCache.set(key, result);
    return result;
  };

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

    let filePath = target;
    let info: FileStat;
    try {
      info = await nodeFileSystem.stat(filePath);
      if (info.isDirectory()) {
        filePath = resolve(filePath, 'index.html');
        info = await nodeFileSystem.stat(filePath);
      }
    } catch {
      return null;
    }

    const mime = assetMimeTypeFor(filePath);
    const canonicalRelPath = `/${relative(base, filePath).replaceAll('\\', '/')}`;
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
    const siblingInfo = siblingPath === null ? null : await getSiblingInfo(siblingPath, info);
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

    if (hasSibling && siblingPath !== null && siblingInfo !== null) {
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
        return new Response(bun.file(siblingPath), { status: 200, headers });
      }
      try {
        const data = await nodeFileSystem.readFile(siblingPath);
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
          raw = await nodeFileSystem.readFile(filePath);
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
      const data = await nodeFileSystem.readFile(filePath);
      return new Response(bodyBytes(data), { status: 200, headers });
    } catch {
      return null;
    }
  };
}
