/** Unit tests for the `@dirijen/platform` `ctx/*` capabilities, against a real temp directory. */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLogger, sleep, which } from '../src/ctx/env.ts';
import { createFs } from '../src/ctx/fs.ts';
import { createGlobMatcher, globToRegExp, randomHex, randomId, randomToken } from '../src/index.ts';
import { assertMode } from './host-paths.ts';

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-ctx-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('fs — write is atomic and owner-only, and leaves no temp file behind', async () => {
  await withDir(async (dir) => {
    const fs = createFs();
    const file = join(dir, 'nested', 'a.json');
    await fs.write(file, 'one');
    await fs.write(file, 'two');
    assert.equal(await fs.read(file), 'two');
    await assertMode(file, 0o600);
    assert.deepEqual(await readdir(join(dir, 'nested')), ['a.json']);
  });
});

test('fs — createExclusive refuses to overwrite, which is what a lock needs', async () => {
  await withDir(async (dir) => {
    const fs = createFs();
    const lock = join(dir, 'lock');
    assert.equal(await fs.createExclusive(lock, 'a'), true);
    assert.equal(await fs.createExclusive(lock, 'b'), false);
    assert.equal(await fs.read(lock), 'a');
  });
});

test('fs — missing paths read as empty, not as errors', async () => {
  await withDir(async (dir) => {
    const fs = createFs();
    assert.equal(await fs.exists(join(dir, 'nope')), false);
    assert.equal(await fs.size(join(dir, 'nope')), 0);
    assert.deepEqual(await fs.list(join(dir, 'nope')), []);
    await fs.remove(join(dir, 'nope'));
  });
});

test('fs — append and readLines round-trip', async () => {
  await withDir(async (dir) => {
    const fs = createFs();
    const file = join(dir, 'log');
    await fs.append(file, 'a\nb\n');
    await fs.append(file, 'c\n');
    const seen: string[] = [];
    for await (const line of fs.readLines(file)) seen.push(line);
    assert.deepEqual(seen, ['a', 'b', 'c']);
  });
});

test('sleep — resolves, and rejects with the abort reason when cancelled', async () => {
  await sleep(1);
  const controller = new AbortController();
  const pending = sleep(5_000, controller.signal);
  controller.abort(new Error('stop'));
  await assert.rejects(pending, /stop/);
  await assert.rejects(sleep(5_000, AbortSignal.abort(new Error('early'))), /early/);
});

test('which — finds a real command and a literal path, and null for the rest', async () => {
  assert.ok(await which('node'));
  assert.equal(await which('definitely-not-a-command-xyz'), null);
  await withDir(async (dir) => {
    const file = join(dir, 'tool');
    await writeFile(file, '');
    assert.equal(await which(file), file);
    assert.equal(await which(join(dir, 'missing')), null);
  });
});

test('which — on Windows tries PATHEXT, and prefers it to an extensionless script', async () => {
  const dir = join('/tools');
  const present = new Set(['node', 'node.exe', 'run.cmd', 'plain'].map((name) => join(dir, name)));
  const fs = {
    access: async (path: string) => {
      if (!present.has(path)) throw new Error('ENOENT');
    },
  };
  const env = { PATH: dir };
  assert.equal(await which('node', env, fs, 'win32'), join(dir, 'node.exe'));
  assert.equal(await which('run.cmd', env, fs, 'win32'), join(dir, 'run.cmd'));
  assert.equal(await which('run', { ...env, PATHEXT: '.CMD' }, fs, 'win32'), join(dir, 'run.cmd'));
  assert.equal(await which('plain', env, fs, 'win32'), join(dir, 'plain'));
  assert.equal(await which('node', env, fs, 'linux'), join(dir, 'node'));
  assert.equal(await which('run', env, fs, 'linux'), null);
});

test('logger — an injected sink wins, and quiet silences the default', () => {
  const seen: Array<[string, unknown]> = [];
  createLogger({ onLog: (level, event) => seen.push([level, event]) }).warn({ a: 1 });
  assert.deepEqual(seen, [['warn', { a: 1 }]]);
  createLogger({ quiet: true }).error('nothing is written');
});

test('glob and random helpers are portable and collision-free', () => {
  assert.equal(globToRegExp('a*b?c').test('a123bXc'), true);
  assert.equal(globToRegExp('a*b?c').test('a123bc'), false);
  const matcher = createGlobMatcher('src-*.ts');
  assert.equal(matcher.test('src-index.ts'), true);
  assert.equal(matcher.test('src-index.js'), false);
  assert.notEqual(randomId(), randomId());
  assert.equal(randomId().length, 36);
  assert.match(randomHex(4), /^[a-f0-9]{8}$/);
  assert.match(randomToken(6), /^[A-Za-z0-9_-]{8}$/);
});
