/**
 * Static assets for the chat UI.
 *
 * `public/` only, `GET`/`HEAD` only, and the resolved path must stay inside the
 * root. The containment check is a guard, not a convention: the browser chooses
 * the URL, so a `..` segment must be impossible to smuggle through decoding.
 */
import type { Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';
import { assetMimeTypeFor } from '@dirijen/web-sdk';
import { isPathInside } from './files/fs-safety.ts';
import { SECURITY_RESPONSE_HEADERS } from './security-headers.ts';

type AcceptedEncoding = 'br' | 'gzip' | 'identity';

interface CachedAsset {
  readonly bytes: Uint8Array;
  readonly encoding: AcceptedEncoding;
}

const COMPRESS_MIN_BYTES = 512;
const CACHE_MAX_ASSET_BYTES = 2 * 1024 * 1024;
const CACHE_MAX_TOTAL_BYTES = 8 * 1024 * 1024;
const CACHE_MAX_ENTRIES = 64;

const IMMUTABLE_PREFIXES = ['/chunks/', '/file-viewer/', '/icons/'] as const;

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
  if (size < COMPRESS_MIN_BYTES || size > CACHE_MAX_ASSET_BYTES || !isCompressibleMime(mime)) {
    return 'identity';
  }
  const accept = req.headers.get('accept-encoding')?.toLowerCase() ?? '';
  if (accept.includes('br')) return 'br';
  if (accept.includes('gzip')) return 'gzip';
  return 'identity';
}

function cacheControlFor(decodedPath: string): string {
  for (const prefix of IMMUTABLE_PREFIXES) {
    if (decodedPath.startsWith(prefix)) {
      return 'public, max-age=31536000, immutable';
    }
  }
  return 'no-cache';
}

function weakEtagFor(info: Stats): string {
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

function compressAsset(raw: Buffer, encoding: AcceptedEncoding): Uint8Array {
  if (encoding === 'br') {
    return brotliCompressSync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 },
    });
  }
  if (encoding === 'gzip') {
    return gzipSync(raw, { level: 6 });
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
export function createStaticFetch(root: string) {
  const base = resolve(root);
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

    let filePath = target;
    let info: Stats;
    try {
      info = await stat(filePath);
      if (info.isDirectory()) {
        filePath = resolve(filePath, 'index.html');
        info = await stat(filePath);
      }
    } catch {
      return null;
    }

    const mime = assetMimeTypeFor(filePath);
    const canonicalRelPath = `/${relative(base, filePath).replaceAll('\\', '/')}`;
    const cacheControl = cacheControlFor(canonicalRelPath);
    const etag = weakEtagFor(info);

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

    const encoding = negotiateEncoding(req, mime, info.size);
    const compressible = isCompressibleMime(mime);

    if (info.size <= CACHE_MAX_ASSET_BYTES) {
      const cacheKey = `${filePath}|${info.size}|${Math.trunc(info.mtimeMs)}|${encoding}`;
      let entry = cache.get(cacheKey);
      if (entry) {
        cache.delete(cacheKey);
        cache.set(cacheKey, entry);
      } else {
        let raw: Buffer;
        try {
          raw = await readFile(filePath);
        } catch {
          return null;
        }
        entry = {
          bytes: compressAsset(raw, encoding),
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
      return new Response(req.method === 'HEAD' ? null : (entry.bytes as unknown as BodyInit), {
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

    const bun = (globalThis as { Bun?: BunFileGlobal }).Bun;
    if (bun && typeof bun.file === 'function') {
      return new Response(bun.file(filePath), { status: 200, headers });
    }

    try {
      const data = await readFile(filePath);
      return new Response(data as unknown as BodyInit, { status: 200, headers });
    } catch {
      return null;
    }
  };
}
