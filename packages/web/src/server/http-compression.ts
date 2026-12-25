/**
 * Async Brotli/Gzip body compression shared by the API wire and static asset
 * server. Negotiation and thresholds live in `http-response.ts`.
 */

import { promisify } from 'node:util';
import { brotliCompress, gzip, constants as zlibConstants } from 'node:zlib';
import { bodyBytes, type ContentEncoding } from './http-response.ts';

const BROTLI_QUALITY = 4;
const GZIP_LEVEL = 6;

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Compress bytes with the negotiated encoding, returning a Response-safe view. */
export async function compressBytes(
  raw: Uint8Array,
  encoding: ContentEncoding,
): Promise<Uint8Array<ArrayBuffer>> {
  if (encoding === 'identity') return bodyBytes(raw);
  const compressed =
    encoding === 'br'
      ? await brotliCompressAsync(raw, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
        })
      : await gzipAsync(raw, { level: GZIP_LEVEL });
  return bodyBytes(compressed);
}
