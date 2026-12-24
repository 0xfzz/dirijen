import { afterEach, expect, test } from 'bun:test';
import { parseTarEntries, readArchiveEntries } from '../src/client/files/previewers/archive-reader.ts';

const writeField = (bytes: Uint8Array, offset: number, text: string): void => {
  for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i) & 0xff;
};

/** One 512-byte header per entry, size 0, so each entry occupies one block. */
const buildTar = (names: readonly string[]): Uint8Array => {
  const bytes = new Uint8Array(names.length * 512);
  names.forEach((name, index) => {
    const base = index * 512;
    writeField(bytes, base, name);
    writeField(bytes, base + 124, '00000000000');
    writeField(bytes, base + 136, '00000000000');
    bytes[base + 156] = 48; // '0' = regular file
  });
  return bytes;
};

const originalDecompressionStream = globalThis.DecompressionStream;

const setDecompressionStream = (value: typeof globalThis.DecompressionStream | undefined): void => {
  Object.defineProperty(globalThis, 'DecompressionStream', {
    value,
    configurable: true,
    writable: true,
  });
};

afterEach(() => {
  setDecompressionStream(originalDecompressionStream);
});

test('TAR parsing caps entries at 5,000 and flags the archive truncated', () => {
  const names = Array.from({ length: 5001 }, (_, index) => `f${index}.txt`);
  const archive = parseTarEntries(buildTar(names), 'tar');
  expect(archive.entries).toHaveLength(5000);
  expect(archive.truncated).toBe(true);
  expect(archive.entries[0]?.path).toBe('f0.txt');
  expect(archive.entries[4999]?.path).toBe('f4999.txt');
});

test('TAR parsing below the cap is not truncated', () => {
  const archive = parseTarEntries(buildTar(['a.txt', 'b.txt']), 'tar');
  expect(archive.entries.map((entry) => entry.path)).toEqual(['a.txt', 'b.txt']);
  expect(archive.truncated).toBe(false);
});

test('gzip dispatch refuses when DecompressionStream is unavailable', async () => {
  setDecompressionStream(undefined);
  await expect(readArchiveEntries('x.tgz', new Uint8Array(0))).rejects.toThrow(/DecompressionStream/);
});
