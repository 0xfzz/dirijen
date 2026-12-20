import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  parseJsonText,
  readJsonFile,
  readJsonFileSync,
  readJsonFrom,
  writeJsonAtomic,
} from '../src/json-file.ts';

const decodeCount = (value: unknown): { count: number } => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected object');
  }
  const count = Reflect.get(value, 'count');
  if (typeof count !== 'number' || !Number.isFinite(count)) {
    throw new Error('expected numeric count');
  }
  return { count };
};

test('parseJsonText returns unknown without a decoder and rejects malformed JSON', () => {
  const parsed: unknown = parseJsonText('{"count":2}');
  assert.deepEqual(parsed, { count: 2 });
  assert.throws(() => parseJsonText('{not-json'), SyntaxError);

  assert.deepEqual(parseJsonText('{"count":2}', decodeCount), { count: 2 });
  assert.throws(() => parseJsonText('{"count":"two"}', decodeCount), /numeric count/);
  assert.throws(() => parseJsonText('[1]', decodeCount), /expected object/);
  assert.throws(() => parseJsonText('{bad', decodeCount), SyntaxError);
});

test('parseJsonText propagates decoder errors for wrong shapes and scalars', () => {
  const decodeScalar = (value: unknown): number => {
    if (typeof value !== 'number') throw new TypeError('expected number');
    return value;
  };
  assert.equal(parseJsonText('3', decodeScalar), 3);
  assert.throws(() => parseJsonText('null', decodeScalar), TypeError);
  assert.throws(() => parseJsonText('"3"', decodeScalar), TypeError);
});

test('readJsonFrom/readJsonFile/readJsonFileSync decode or return unknown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-json-file-'));
  try {
    const path = join(dir, 'state.json');
    await writeJsonAtomic(path, { count: 4 });

    const rawSync: unknown = readJsonFileSync(path);
    assert.deepEqual(rawSync, { count: 4 });
    assert.deepEqual(readJsonFileSync(path, decodeCount), { count: 4 });

    const rawAsync: unknown = await readJsonFile(path);
    assert.deepEqual(rawAsync, { count: 4 });
    assert.deepEqual(await readJsonFile(path, decodeCount), { count: 4 });

    const source = { read: async (target: string) => await readFile(target, 'utf8') };
    const rawFrom: unknown = await readJsonFrom(source, path);
    assert.deepEqual(rawFrom, { count: 4 });
    assert.deepEqual(await readJsonFrom(source, path, decodeCount), { count: 4 });

    await writeFile(path, '{"count":"four"}');
    assert.deepEqual(readJsonFileSync(path), { count: 'four' });
    assert.throws(() => readJsonFileSync(path, decodeCount), /numeric count/);
    await assert.rejects(() => readJsonFile(path, decodeCount), /numeric count/);
    await assert.rejects(() => readJsonFrom(source, path, decodeCount), /numeric count/);

    await writeFile(path, '{bad');
    assert.throws(() => readJsonFileSync(path), SyntaxError);
    await assert.rejects(() => readJsonFile(path), SyntaxError);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
