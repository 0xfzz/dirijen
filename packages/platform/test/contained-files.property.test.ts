/**
 * Contained copies never read from, or write to, anywhere outside the two roots,
 * whatever the path says and wherever links in either tree point.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { copyContainedFile, isSafeRelativePath, readContainedFile } from '../src/contained-files.ts';

const PARAMS = { numRuns: process.env['FC_PROFILE'] === 'deep' ? 1_000 : 200 };

test('property: a safe path has no root, no parent step and no .git', async () => {
  const segment = fc.constantFrom('..', '.', '', 'a', 'b c', '.git', '.Git', '.github', 'C:');
  await fc.assert(
    fc.property(fc.array(segment, { maxLength: 5 }), fc.constantFrom('/', '\\'), (segments, separator) => {
      const path = segments.join(separator);
      const unsafe =
        path === '' ||
        /^([\\/]|[A-Za-z]:)/.test(path) ||
        path.split(/[\\/]/).some((part) => part === '' || part === '..' || part.toLowerCase() === '.git');
      assert.equal(isSafeRelativePath(path), !unsafe);
    }),
    PARAMS,
  );
});

/** Source and target trees seeded with links that stay inside and that escape. */
async function sandbox() {
  const dir = await mkdtemp(join(tmpdir(), 'contained-'));
  const [source, target, outside] = [join(dir, 'source'), join(dir, 'target'), join(dir, 'outside')];
  for (const root of [source, target, outside]) await mkdir(join(root, 'sub'), { recursive: true });
  await writeFile(join(outside, 'file'), 'secret');
  await writeFile(join(outside, 'sub', 'file'), 'secret');
  await writeFile(join(source, 'file'), 'public');
  await writeFile(join(source, 'sub', 'file'), 'public');
  await symlink(outside, join(source, 'out'));
  await symlink(join(outside, 'file'), join(source, 'leak'));
  await symlink('sub', join(source, 'in'));
  await symlink(outside, join(target, 'in'));
  await symlink(join(outside, 'missing'), join(target, 'file'));
  return { dir, source, target, outside };
}

const listing = async (root: string): Promise<string[]> => (await readdir(root, { recursive: true })).sort();

test('property: no path reaches outside either root', async () => {
  const box = await sandbox();
  const before = await listing(box.outside);
  const segment = fc.constantFrom('..', 'sub', 'in', 'out', 'leak', 'file', 'outside', 'source', '.git');
  try {
    await fc.assert(
      fc.asyncProperty(fc.array(segment, { minLength: 1, maxLength: 4 }), async (segments) => {
        const path = segments.join('/');
        const outcome = await copyContainedFile({ sourceRoot: box.source, targetRoot: box.target, path });
        if (outcome.status === 'copied') {
          assert.equal(await readFile(join(box.target, path), 'utf8'), 'public');
          await rm(join(box.target, path));
        }
        const content = await readContainedFile(box.source, path).catch(() => null);
        assert.notEqual(content?.toString(), 'secret');
        assert.deepEqual(await listing(box.outside), before);
      }),
      PARAMS,
    );
  } finally {
    await rm(box.dir, { recursive: true, force: true });
  }
});

test('escaping links are refused by name, and existing files are never overwritten', async () => {
  const box = await sandbox();
  const copy = (path: string) => copyContainedFile({ sourceRoot: box.source, targetRoot: box.target, path });
  try {
    assert.deepEqual(await copy('leak'), { status: 'refused', reason: 'source_escapes' });
    assert.deepEqual(await copy('out/file'), { status: 'refused', reason: 'source_escapes' });
    // `in` is inside the source, but the target's `in` leads outside it.
    assert.deepEqual(await copy('in/file'), { status: 'refused', reason: 'destination_escapes' });
    assert.deepEqual(await copy('file'), { status: 'exists' });
    assert.equal((await copy('sub/file')).status, 'copied');
    // The source has a directory where the target has a plain file.
    await mkdir(join(box.source, 'clash'));
    await writeFile(join(box.source, 'clash', 'file'), 'public');
    await writeFile(join(box.target, 'clash'), 'tracked');
    assert.deepEqual(await copy('clash/file'), { status: 'refused', reason: 'not_a_file' });
  } finally {
    await rm(box.dir, { recursive: true, force: true });
  }
});
