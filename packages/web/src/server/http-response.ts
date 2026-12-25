/**
 * Pure HTTP response helpers shared by the API wire, static asset server, and
 * binary/file routes.
 *
 * Kept free of Node built-ins so formal models and pure unit tests can import
 * it; zlib compression lives in `http-compression.ts`.
 */

export type ContentEncoding = 'br' | 'gzip' | 'identity';

/** Small static assets are cheap enough to compress at runtime. */
export const STATIC_COMPRESS_MIN_BYTES = 512;
/** JSON smaller than this is cheaper uncompressed (wire + CPU). */
export const API_COMPRESS_MIN_BYTES = 1024;

export function isCompressibleMime(mime: string): boolean {
  return (
    mime.startsWith('text/') ||
    mime.startsWith('application/javascript') ||
    mime.startsWith('application/json') ||
    mime.startsWith('application/wasm') ||
    mime.startsWith('application/manifest+json') ||
    mime.startsWith('image/svg+xml')
  );
}

export function selectAcceptedEncoding(acceptEncoding: string | null | undefined): ContentEncoding {
  const accept = (acceptEncoding ?? '').toLowerCase();
  if (accept.includes('br')) return 'br';
  if (accept.includes('gzip')) return 'gzip';
  return 'identity';
}

export interface CompressionNegotiationOptions {
  readonly size: number;
  readonly minBytes: number;
  readonly mime?: string;
  readonly requireCompressibleMime?: boolean;
}

/** Negotiate Brotli/Gzip/identity from `Accept-Encoding` and body constraints. */
export function negotiateEncoding(
  acceptEncoding: string | null | undefined,
  options: CompressionNegotiationOptions,
): ContentEncoding {
  if (options.size < options.minBytes) return 'identity';
  if (options.requireCompressibleMime === true && !isCompressibleMime(options.mime ?? '')) {
    return 'identity';
  }
  return selectAcceptedEncoding(acceptEncoding);
}

/**
 * View `bytes` over a plain `ArrayBuffer` (what `Response` bodies require)
 * without copying: `Buffer` results from zlib/`readFile` already have one,
 * this only re-types the view. Falls back to a copy for exotic backings.
 */
export function bodyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return Uint8Array.from(bytes);
}

/** Merge one Vary token without duplicating it or overriding `*`. */
export function withVaryToken(current: string | null, token: string): string {
  if (current === null || current.trim() === '') return token;
  if (current.includes('*')) return current;
  const tokens = current.split(',').map((part) => part.trim().toLowerCase());
  if (tokens.includes(token.toLowerCase())) return current;
  return `${current}, ${token}`;
}

export interface BinaryResponseDisposition {
  readonly type: 'inline' | 'attachment';
  readonly filename: string;
}

export interface BinaryResponseHeadersOptions {
  readonly contentType: string;
  readonly contentLength: number;
  readonly disposition?: BinaryResponseDisposition;
  readonly cacheControl?: string;
  readonly etag?: string;
  readonly contentSecurityPolicy?: string;
  /** Additional baseline headers (for example security headers on static assets). */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Headers for a binary/byte response: content metadata, `nosniff`, optional
 * disposition/cache/etag/CSP. Callers supply a sanitized filename.
 */
export function binaryResponseHeaders(options: BinaryResponseHeadersOptions): Record<string, string> {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
    'content-type': options.contentType,
    'content-length': String(options.contentLength),
    'x-content-type-options': 'nosniff',
  };
  if (options.disposition !== undefined) {
    headers['content-disposition'] =
      `${options.disposition.type}; filename="${options.disposition.filename}"`;
  }
  if (options.cacheControl !== undefined) headers['cache-control'] = options.cacheControl;
  if (options.etag !== undefined) headers['etag'] = options.etag;
  if (options.contentSecurityPolicy !== undefined) {
    headers['content-security-policy'] = options.contentSecurityPolicy;
  }
  return headers;
}
