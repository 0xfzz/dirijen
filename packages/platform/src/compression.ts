/** zstd for stored text, behind the platform so stores stay runtime-neutral. */
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';

export const compressText = (text: string): Uint8Array => zstdCompressSync(text);

export const decompressText = (bytes: Uint8Array): string => zstdDecompressSync(bytes).toString('utf8');
