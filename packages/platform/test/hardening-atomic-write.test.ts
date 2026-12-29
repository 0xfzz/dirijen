import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { type AtomicWriteFs, writeFileAtomic } from '../src/atomic-write.ts';

type FailureStage = 'open' | 'write' | 'sync' | 'close' | 'rename' | undefined;

function atomicFixture(failAt: FailureStage): {
  fs: AtomicWriteFs;
  files: Map<string, string>;
  events: string[];
} {
  const files = new Map<string, string>([['/tmp/state.txt', 'committed-old']]);
  const events: string[] = [];
  const fs: AtomicWriteFs = {
    mkdir: async (path: string) => {
      events.push(`mkdir:${path}`);
    },
    open: async (path: string) => {
      events.push(`open:${path}`);
      files.set(path, '');
      if (failAt === 'open') throw new Error('synthetic open failure');
      return {
        read: async () => ({ bytesRead: 0 }),
        write: async () => ({ bytesWritten: 0 }),
        writeFile: async (data: string | Uint8Array) => {
          events.push(`write:${path}`);
          if (failAt === 'write') throw new Error('synthetic write failure');
          files.set(path, typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));
        },
        stat: async () => ({
          isDirectory: () => false,
          isFile: () => true,
          isSymbolicLink: () => false,
          size: files.get(path)?.length ?? 0,
          mtimeMs: 1,
        }),
        sync: async () => {
          events.push(`sync:${path}`);
          if (failAt === 'sync') throw new Error('synthetic sync failure');
        },
        close: async () => {
          events.push(`close:${path}`);
          if (failAt === 'close') throw new Error('synthetic close failure');
        },
      };
    },
    rename: async (from: string, to: string) => {
      events.push(`rename:${from}:${to}`);
      if (failAt === 'rename') throw new Error('synthetic rename failure');
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    rm: async (path: string) => {
      events.push(`rm:${path}`);
      files.delete(path);
    },
  };
  return { fs, files, events };
}

for (const stage of ['open', 'write', 'sync', 'close', 'rename'] as const) {
  test(`atomic write cleans only its owned temp after ${stage} failure`, async () => {
    const { fs, files, events } = atomicFixture(stage);
    await assert.rejects(
      writeFileAtomic('/tmp/state.txt', 'replacement', {}, fs),
      new RegExp(`synthetic ${stage} failure`),
    );
    assert.equal(files.get('/tmp/state.txt'), 'committed-old');
    assert.deepEqual(
      [...files.keys()].filter((path) => path !== '/tmp/state.txt'),
      [],
    );
    const renameIndex = events.findIndex((event) => event.startsWith('rename:'));
    const cleanupIndex = events.findIndex((event) => event.startsWith('rm:'));
    assert.ok(cleanupIndex >= 0, 'owned temp cleanup was attempted');
    assert.ok(cleanupIndex > renameIndex, 'cleanup does not precede the rename attempt');
    assert.equal(
      events.some((event) => event === 'rm:/tmp/state.txt'),
      false,
    );
  });
}

test('successful atomic write never cleans the temp or committed target', async () => {
  const { fs, files, events } = atomicFixture(undefined);
  await writeFileAtomic('/tmp/state.txt', 'replacement', {}, fs);
  assert.equal(files.get('/tmp/state.txt'), 'replacement');
  assert.deepEqual([...files.keys()], ['/tmp/state.txt']);
  assert.equal(
    events.some((event) => event.startsWith('rm:')),
    false,
  );
  assert.equal(
    events.some((event) => event.startsWith(`mkdir:${dirname('/tmp/state.txt')}`)),
    true,
  );
});
