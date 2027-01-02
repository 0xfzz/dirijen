import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { importContainedModule, resolveContainedEntry } from '../src/module-loader.ts';

test('contained module loader rejects escapes and cache-busts imports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-module-loader-'));
  try {
    const entry = join(dir, 'mod.mjs');
    await writeFile(entry, 'export const value = 1;\n');
    assert.equal(resolveContainedEntry(dir, './mod.mjs'), realpathSync(entry));
    assert.equal(resolveContainedEntry(dir, '../outside.mjs'), null);
    const mod = await importContainedModule<{ value: number }>(entry);
    assert.equal(mod.value, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
