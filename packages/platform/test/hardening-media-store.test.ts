import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createNodeFileSystem, type FileSystem } from '../src/fs.ts';
import { createMediaStore, type ImageTranscoderPort } from '../src/media.ts';

const PNG_INPUT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP_OUTPUT = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);

function fakeTranscoder(bytes: Uint8Array): ImageTranscoderPort {
  return {
    transcode: async () => ({ bytes, mediaType: 'image/webp', width: 1, height: 1 }),
  };
}

test('media store rejects an individually over-cap object before creating files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-media-self-cap-'));
  try {
    const store = createMediaStore({
      dir,
      transcoder: fakeTranscoder(WEBP_OUTPUT),
      maxTotalBytes: WEBP_OUTPUT.byteLength - 1,
    });
    assert.equal(await store.put({ data: PNG_INPUT, mediaType: 'image/png' }), undefined);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('media eviction failures propagate and roll back the newly inserted object', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-media-eviction-failure-'));
  try {
    const real = createNodeFileSystem();
    const firstStore = createMediaStore({
      dir,
      fs: real,
      transcoder: fakeTranscoder(WEBP_OUTPUT),
      maxTotalBytes: WEBP_OUTPUT.byteLength + 1,
    });
    const first = await firstStore.put({ data: PNG_INPUT, mediaType: 'image/png' });
    assert.ok(first !== undefined);

    const failingFs = Object.create(real) as FileSystem;
    failingFs.unlink = async (path: string) => {
      if (path === join(dir, first.mediaId)) throw new Error('synthetic eviction failure');
      await real.unlink(path);
    };
    const secondStore = createMediaStore({
      dir,
      fs: failingFs,
      transcoder: fakeTranscoder(new Uint8Array([...WEBP_OUTPUT, 9])),
      maxTotalBytes: WEBP_OUTPUT.byteLength + 1,
    });
    await assert.rejects(
      secondStore.put({ data: PNG_INPUT, mediaType: 'image/png' }),
      /synthetic eviction failure/,
    );

    assert.deepEqual((await readdir(dir)).sort(), [first.mediaId, `${first.mediaId}.json`].sort());
    assert.equal(await firstStore.has(first.mediaId), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
