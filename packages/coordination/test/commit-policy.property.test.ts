/**
 * The two guards on agent-influenced input to an integration commit: the trailer
 * built from a participant's name, and the test for changes that rewrite hooks.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { classifyCommitFailure, coAuthorTrailer } from '../src/workspace/commit.ts';
import { hookDefiningChanges } from '../src/workspace/hooks.ts';
import { fcParams } from './setup-fc.ts';

const anyText = fc.string({ unit: 'binary', maxLength: 200 });

test('property: no participant name or id can add a second trailer line', async () => {
  await fc.assert(
    fc.property(anyText, anyText, (id, name) => {
      assert.match(
        coAuthorTrailer(id, `${name}\nSigned-off-by: someone <a@b>`),
        /^Co-Authored-By: [^<>\p{Cc}\p{Zl}\p{Zp}]{1,72} <[A-Za-z0-9._-]+@dirijen\.invalid>$/u,
      );
    }),
    fcParams,
  );
});

const anyCase = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) => [...text].map((char, i) => (upper[i] ? char.toUpperCase() : char)).join(''));
const name = fc.stringMatching(/^[a-z]{1,6}$/);

test('property: everything under a hooks directory is caught, in any letter case', async () => {
  const installed = new Set<string>();
  await fc.assert(
    fc.property(
      name.chain((dir) => fc.tuple(fc.constant(`.${dir}`), anyCase(`.${dir}`))),
      name,
      ([dir, spelled], file) => {
        const hooks = { trackedDirs: [dir], installed };
        assert.deepEqual(hookDefiningChanges([`${spelled}/${file}`, spelled], hooks), [
          `${spelled}/${file}`,
          spelled,
        ]);
        // A sibling that only shares the prefix is not inside.
        assert.deepEqual(hookDefiningChanges([`${spelled}x/${file}`, file], hooks), []);
      },
    ),
    fcParams,
  );
});

test('hook manager files count only while a hook is installed to run them', () => {
  const changed = ['.husky/pre-commit', 'lefthook.yml', '.pre-commit-config.yaml', 'src/app.ts'];
  const installed = new Set(['pre-commit']);
  assert.deepEqual(hookDefiningChanges(changed, { trackedDirs: [], installed }), changed.slice(0, 3));
  assert.deepEqual(hookDefiningChanges(changed, { trackedDirs: [], installed: new Set() }), []);
  assert.deepEqual(hookDefiningChanges(changed, { trackedDirs: [''], installed }), changed);
});

test('property: signing failures are told apart from hook failures', async () => {
  await fc.assert(
    fc.property(fc.string(), fc.boolean(), (noise, hooksRan) => {
      assert.equal(
        classifyCommitFailure(`${noise}\nerror: gpg failed to sign the data`, hooksRan),
        'signing_failed',
      );
    }),
    fcParams,
  );
  assert.equal(classifyCommitFailure('lint failed', true), 'hook_failed');
  assert.equal(classifyCommitFailure('index.lock exists', false), 'commit_failed');
});
