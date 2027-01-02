import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FileSystem } from '../src/fs.ts';
import {
  createMediaStore,
  DEFAULT_MEDIA_MAX_EDGE,
  DEFAULT_MEDIA_MAX_INPUT_BYTES,
  DEFAULT_MEDIA_MAX_NAME_LENGTH,
  DEFAULT_MEDIA_MAX_OUTPUT_BYTES,
  DEFAULT_MEDIA_MAX_TOTAL_BYTES,
  DEFAULT_MEDIA_TRANSCODE_ATTEMPTS,
  DEFAULT_MEDIA_TRANSCODE_MIN_QUALITY,
  DEFAULT_MEDIA_TRANSCODE_QUALITY,
  DEFAULT_MEDIA_TRANSCODE_QUALITY_STEP,
  DEFAULT_MEDIA_TRANSCODE_SCALE_STEP,
  decodeMediaPayload,
  type ImageTranscoderPort,
  isSafeMediaType,
  sniffRasterMediaType,
} from '../src/media.ts';
import { withPosixPaths } from './host-paths.ts';

const PNG_INPUT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP_OUTPUT = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);

function fakeTranscoder(
  overrides: Partial<Awaited<ReturnType<ImageTranscoderPort['transcode']>>> = {},
): ImageTranscoderPort {
  return {
    async transcode() {
      return {
        bytes: WEBP_OUTPUT,
        mediaType: 'image/webp',
        width: 16,
        height: 12,
        ...overrides,
      };
    },
  };
}

test('decode/sniff/allowlist only accept safe raster media', () => {
  assert.equal(isSafeMediaType('image/png'), true);
  assert.equal(isSafeMediaType('IMAGE/JPEG; charset=x'), true);
  assert.equal(isSafeMediaType('image/svg+xml'), false);
  assert.equal(isSafeMediaType('text/html'), false);
  assert.equal(sniffRasterMediaType(PNG_INPUT), 'image/png');
  assert.equal(sniffRasterMediaType(new Uint8Array([1, 2, 3])), undefined);
  const decoded = decodeMediaPayload(`data:image/png;base64,${Buffer.from(PNG_INPUT).toString('base64')}`);
  assert.equal(decoded?.mediaType, 'image/png');
  assert.deepEqual([...(decoded?.bytes ?? [])], [...PNG_INPUT]);
  assert.equal(decodeMediaPayload('data:image/png,not-base64'), undefined);
  assert.equal(decodeMediaPayload(''), undefined);
});

test('media store transcodes, dedupes by sha256, reads, deletes and GCs bounded entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-media-'));
  try {
    const store = createMediaStore({ dir, transcoder: fakeTranscoder(), maxTotalBytes: 64 });
    assert.equal(await store.put({ data: PNG_INPUT, mediaType: 'image/svg+xml' }), undefined);
    const first = await store.put({ data: PNG_INPUT, mediaType: 'image/png', name: 'shot.png' });
    assert.ok(first !== undefined);
    assert.equal(first.mediaType, 'image/webp');
    assert.equal(first.width, 16);
    assert.equal(first.height, 12);
    assert.equal(first.name, 'shot.png');
    assert.equal(first.bytes, WEBP_OUTPUT.byteLength);
    const again = await store.put({ data: PNG_INPUT, mediaType: 'image/png' });
    assert.equal(again?.mediaId, first.mediaId, 'identical compressed bytes dedupe');
    const file = await store.read(first.mediaId);
    assert.deepEqual([...(file?.bytes ?? [])], [...WEBP_OUTPUT]);
    assert.equal(await store.has(first.mediaId), true);
    assert.equal(await store.read('../../etc/passwd'), undefined);

    // Different output bytes produce a distinct content-addressed entry.
    const secondTranscoder = fakeTranscoder({ bytes: new Uint8Array([...WEBP_OUTPUT, 9]) });
    const secondStore = createMediaStore({ dir, transcoder: secondTranscoder });
    const second = await secondStore.put({ data: PNG_INPUT, mediaType: 'image/png', name: 'b.png' });
    assert.ok(second !== undefined && second.mediaId !== first.mediaId);
    assert.equal(await store.has(first.mediaId), true);

    // Bounded total size evicts older media.
    const evictDir = await mkdtemp(join(tmpdir(), 'dirijen-media-evict-'));
    try {
      const evictFirstStore = createMediaStore({
        dir: evictDir,
        transcoder: fakeTranscoder(),
        maxTotalBytes: WEBP_OUTPUT.byteLength + 2,
      });
      const evictSecondStore = createMediaStore({
        dir: evictDir,
        transcoder: secondTranscoder,
        maxTotalBytes: WEBP_OUTPUT.byteLength + 2,
      });
      const evictFirst = await evictFirstStore.put({ data: PNG_INPUT, mediaType: 'image/png' });
      const evictSecond = await evictSecondStore.put({
        data: PNG_INPUT,
        mediaType: 'image/png',
        name: 'b.png',
      });
      assert.ok(evictFirst !== undefined && evictSecond !== undefined);
      assert.equal(await evictSecondStore.has(evictFirst.mediaId), false);
      assert.equal(await evictSecondStore.has(evictSecond.mediaId), true);
      const dataFiles = (await readdir(evictDir)).filter((name) => !name.endsWith('.json'));
      assert.ok(dataFiles.length <= 1, 'byte cap evicts old entries');
    } finally {
      await rm(evictDir, { recursive: true, force: true });
    }

    assert.equal(await store.delete(second.mediaId), undefined);
    assert.equal(await store.has(second.mediaId), false);
    const removed = await store.gc(new Set([first.mediaId]));
    assert.ok(removed >= 0);
    assert.equal(await store.has(first.mediaId), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('media store creates missing parent dirs and fsyncs before rename', async () => {
  const base = await mkdtemp(join(tmpdir(), 'dirijen-media-nested-'));
  try {
    const dir = join(base, 'missing', 'parent', 'media');
    const store = createMediaStore({ dir, transcoder: fakeTranscoder() });
    const stored = await store.put({ data: PNG_INPUT, mediaType: 'image/png', name: 'nested.png' });
    assert.ok(stored !== undefined);
    const readBack = await store.read(stored.mediaId);
    assert.equal(readBack?.info.name, 'nested.png');
    assert.equal(readBack?.info.bytes, WEBP_OUTPUT.byteLength);
  } finally {
    await rm(base, { recursive: true, force: true });
  }

  const events: string[] = [];
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['/']);
  const ensureParents = (path: string): void => {
    const parts = path.split('/').filter((part) => part !== '');
    let current = '';
    for (const part of parts.slice(0, -1)) {
      current += `/${part}`;
      dirs.add(current);
    }
  };
  const fakeFs = {
    mkdir: async (path: string, opts?: { recursive?: boolean; mode?: number }) => {
      events.push(`mkdir:${path}:${opts?.recursive}:${opts?.mode}`);
      ensureParents(path);
      dirs.add(path);
    },
    open: async (path: string, flags?: string | number, mode?: number) => {
      events.push(`open:${path}:${String(flags)}:${mode}`);
      return {
        read: async () => ({ bytesRead: 0 }),
        write: async () => ({ bytesWritten: 0 }),
        writeFile: async (data: string | Uint8Array) => {
          events.push(`handle-write:${path}`);
          files.set(path, typeof data === 'string' ? new TextEncoder().encode(data) : data);
        },
        stat: async () => ({
          isDirectory: () => false,
          isFile: () => true,
          isSymbolicLink: () => false,
          size: 0,
          mtimeMs: 1,
        }),
        close: async () => {
          events.push(`close:${path}`);
        },
        sync: async () => {
          events.push(`sync:${path}`);
        },
      };
    },
    rename: async (from: string, to: string) => {
      events.push(`rename:${from}->${to}`);
      const data = files.get(from);
      if (data === undefined) throw new Error(`missing ${from}`);
      files.delete(from);
      files.set(to, data);
    },
    rm: async (path: string) => {
      events.push(`rm:${path}`);
      files.delete(path);
    },
    readFile: async (path: string) => {
      const data = files.get(path);
      if (data === undefined) throw new Error(`missing ${path}`);
      return data;
    },
    stat: async (path: string) => {
      if (!files.has(path)) throw new Error(`missing ${path}`);
      return {
        isDirectory: () => false,
        isFile: () => true,
        isSymbolicLink: () => false,
        size: files.get(path)?.byteLength ?? 0,
        mtimeMs: 1,
      };
    },
    readdir: async (path: string) =>
      [...files.keys()]
        .filter((file) => file.startsWith(`${path}/`))
        .map((file) => file.slice(path.length + 1)),
    unlink: async (path: string) => {
      files.delete(path);
    },
  };
  const store = createMediaStore({
    dir: '/state/media',
    fs: withPosixPaths(fakeFs) as unknown as FileSystem,
    transcoder: fakeTranscoder(),
  });
  const stored = await store.put({ data: PNG_INPUT, mediaType: 'image/png' });
  assert.ok(stored !== undefined);
  const byteWrite = events.findIndex(
    (event) => event.startsWith('open:/state/media/') && event.includes(':w:384'),
  );
  assert.ok(byteWrite >= 0, 'byte file opened with 0600');
  const syncEvent = events.findIndex((event) => event.startsWith('sync:/state/media/'));
  const renameEvent = events.findIndex((event) => event.startsWith('rename:/state/media/'));
  assert.ok(syncEvent >= 0 && renameEvent > syncEvent, 'fsync happens before rename');
  assert.ok(events.some((event) => event.startsWith('mkdir:/state/media:true:448')));
  assert.ok(
    events.some((event) => event.startsWith('open:') && event.includes('.json.') && event.endsWith(':w:384')),
  );
});

test('media store falls back to bounded original when transcoder fails', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-media-fallback-'));
  try {
    const failing: ImageTranscoderPort = { transcode: async () => undefined };
    const store = createMediaStore({ dir, transcoder: failing, maxOutputBytes: 64 });
    const stored = await store.put({ data: PNG_INPUT, mediaType: 'image/png' });
    assert.ok(stored !== undefined);
    assert.equal(stored.mediaType, 'image/png');
    assert.equal(stored.width, undefined);
    const oversized = createMediaStore({ dir, transcoder: failing, maxOutputBytes: 4 });
    assert.equal(await oversized.put({ data: PNG_INPUT, mediaType: 'image/png' }), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('media caps/transcoder tuning are named constants and maxNameLength is an option', async () => {
  assert.equal(DEFAULT_MEDIA_MAX_EDGE, 1600);
  assert.equal(DEFAULT_MEDIA_MAX_OUTPUT_BYTES, 512 * 1024);
  assert.equal(DEFAULT_MEDIA_MAX_INPUT_BYTES, 20 * 1024 * 1024);
  assert.equal(DEFAULT_MEDIA_MAX_TOTAL_BYTES, 256 * 1024 * 1024);
  assert.equal(DEFAULT_MEDIA_MAX_NAME_LENGTH, 200);
  assert.equal(DEFAULT_MEDIA_TRANSCODE_QUALITY, 82);
  assert.equal(DEFAULT_MEDIA_TRANSCODE_ATTEMPTS, 5);
  assert.equal(DEFAULT_MEDIA_TRANSCODE_SCALE_STEP, 0.75);
  assert.equal(DEFAULT_MEDIA_TRANSCODE_MIN_QUALITY, 45);
  assert.equal(DEFAULT_MEDIA_TRANSCODE_QUALITY_STEP, 12);

  const dir = await mkdtemp(join(tmpdir(), 'dirijen-media-name-'));
  try {
    const store = createMediaStore({ dir, transcoder: fakeTranscoder(), maxNameLength: 4 });
    const stored = await store.put({ data: PNG_INPUT, mediaType: 'image/png', name: 'long-name.png' });
    assert.equal(stored?.name, 'long');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
