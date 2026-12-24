/**
 * Zero-dependency archive inspector supporting `.zip` (Central Directory),
 * `.tar` (POSIX/USTAR 512-byte headers), and `.tar.gz` / `.tgz` / `.gz`
 * via the browser's built-in `DecompressionStream('gzip')`.
 */

export interface ArchiveEntry {
  readonly path: string;
  readonly size: number;
  readonly compressedSize: number | null;
  readonly isDirectory: boolean;
  readonly modifiedAt: string | null;
}

export interface ParsedArchive {
  readonly format: 'zip' | 'tar' | 'tar.gz' | 'gzip';
  readonly entries: readonly ArchiveEntry[];
  readonly truncated: boolean;
}

export const MAX_ARCHIVE_FETCH_BYTES = 32 * 1024 * 1024;
export const MAX_GZIP_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 5_000;

let utf8Decoder: TextDecoder | null = null;

function decodeUtf8(bytes: Uint8Array): string {
  if (utf8Decoder === null) utf8Decoder = new TextDecoder('utf-8', { fatal: false });
  return utf8Decoder.decode(bytes);
}

function dosDateTimeToIso(dosTime: number, dosDate: number): string | null {
  if (dosDate === 0 && dosTime === 0) return null;
  const year = 1980 + ((dosDate >> 9) & 0x7f);
  const month = ((dosDate >> 5) & 0x0f) - 1;
  const day = dosDate & 0x1f;
  const hours = (dosTime >> 11) & 0x1f;
  const minutes = (dosTime >> 5) & 0x3f;
  const seconds = (dosTime & 0x1f) * 2;
  const dt = new Date(Date.UTC(year, month, day, hours, minutes, seconds));
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

export function parseZipEntries(bytes: Uint8Array): ParsedArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Locate End of Central Directory (0x06054b50) within the last 64 KiB + 22 bytes.
  const minOffset = Math.max(0, bytes.length - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory record not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset >= bytes.length) {
    throw new Error('Invalid ZIP archive: Central Directory offset out of range.');
  }

  const entries: ArchiveEntry[] = [];
  let cursor = cdOffset;
  const limit = Math.min(totalEntries, MAX_ARCHIVE_ENTRIES);

  for (let i = 0; i < limit && cursor + 46 <= bytes.length; i += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const modTime = view.getUint16(cursor + 12, true);
    const modDate = view.getUint16(cursor + 14, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) break;

    const name = decodeUtf8(bytes.subarray(nameStart, nameEnd));
    entries.push({
      path: name,
      size: uncompressedSize,
      compressedSize,
      isDirectory: name.endsWith('/'),
      modifiedAt: dosDateTimeToIso(modTime, modDate),
    });
    cursor = nameEnd + extraLen + commentLen;
  }

  return {
    format: 'zip',
    entries,
    truncated: totalEntries > MAX_ARCHIVE_ENTRIES,
  };
}

function readAsciiField(bytes: Uint8Array, start: number, length: number): string {
  let end = start;
  const max = Math.min(bytes.length, start + length);
  while (end < max && bytes[end] !== 0) end += 1;
  return decodeUtf8(bytes.subarray(start, end)).trim();
}

function parseOctal(bytes: Uint8Array, start: number, length: number): number {
  const raw = readAsciiField(bytes, start, length);
  if (raw === '') return 0;
  const parsed = Number.parseInt(raw, 8);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseTarEntries(
  bytes: Uint8Array,
  format: 'tar' | 'tar.gz' = 'tar',
  streamTruncated = false,
): ParsedArchive {
  const entries: ArchiveEntry[] = [];
  let offset = 0;

  while (offset + 512 <= bytes.length && entries.length < MAX_ARCHIVE_ENTRIES) {
    // Two consecutive zero blocks mark end of archive; single zero block also ends.
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (bytes[offset + i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const name = readAsciiField(bytes, offset, 100);
    const size = parseOctal(bytes, offset + 124, 12);
    const mtimeSeconds = parseOctal(bytes, offset + 136, 12);
    const typeFlag = bytes[offset + 156];
    const prefix = readAsciiField(bytes, offset + 345, 155);
    const fullPath = prefix !== '' ? `${prefix}/${name}` : name;
    const isDirectory = typeFlag === 53 || fullPath.endsWith('/'); // '5' = directory

    if (fullPath !== '' && typeFlag !== 76 && typeFlag !== 120 && typeFlag !== 103) {
      entries.push({
        path: fullPath,
        size,
        compressedSize: null,
        isDirectory,
        modifiedAt: mtimeSeconds > 0 ? new Date(mtimeSeconds * 1000).toISOString() : null,
      });
    }

    const dataBlocks = Math.ceil(size / 512);
    offset += 512 + dataBlocks * 512;
  }

  return {
    format,
    entries,
    truncated: streamTruncated || entries.length >= MAX_ARCHIVE_ENTRIES,
  };
}

async function gunzipBounded(bytes: Uint8Array): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser DecompressionStream API is unavailable.');
  }
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > MAX_GZIP_DECOMPRESSED_BYTES) {
        const remaining = MAX_GZIP_DECOMPRESSED_BYTES - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return { bytes: out, truncated };
}

export async function readArchiveEntries(filename: string, bytes: Uint8Array): Promise<ParsedArchive> {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.zip')) {
    return parseZipEntries(bytes);
  }
  if (lower.endsWith('.tar')) {
    return parseTarEntries(bytes, 'tar');
  }
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const { bytes: tarBytes, truncated } = await gunzipBounded(bytes);
    return parseTarEntries(tarBytes, 'tar.gz', truncated);
  }
  if (lower.endsWith('.gz')) {
    const { bytes: payload, truncated } = await gunzipBounded(bytes);
    const innerName = filename.replace(/\.gz$/i, '') || 'payload';
    return {
      format: 'gzip',
      entries: [
        {
          path: innerName,
          size: payload.byteLength,
          compressedSize: bytes.byteLength,
          isDirectory: false,
          modifiedAt: null,
        },
      ],
      truncated,
    };
  }
  throw new Error(`Unsupported archive format: ${filename}`);
}
