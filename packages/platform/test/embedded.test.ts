/** Compiled-in modules: used only while the source file is not newer than the build. */
import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { embedModules } from '../src/embedded.ts';
import { importContainedModule } from '../src/module-loader.ts';

test('a compiled module stands in for its file until the file changes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-embedded-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'entry.mjs');
  await writeFile(path, "export const from = 'disk';\n");
  await utimes(path, new Date(1_000_000), new Date(1_000_000));
  embedModules({
    builtAtMs: 2_000_000,
    modules: { [path]: async () => ({ from: 'program' }) },
    packages: {},
  });

  assert.equal((await importContainedModule<{ from: string }>(path)).from, 'program');

  await utimes(path, new Date(3_000_000), new Date(3_000_000));
  assert.equal((await importContainedModule<{ from: string }>(path)).from, 'disk');
});
