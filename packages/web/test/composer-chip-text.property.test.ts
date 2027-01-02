import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutReferenceToken, segmentPromptText } from '@dirijen/web-sdk';
import * as fc from 'fast-check';
import { carryCaret, spliceBesideChips } from '../src/client/composer/editor/editor-dom.ts';
import { findMentionPaletteMatch } from '../src/client/composer/mention/grammar.ts';

const chip = {
  id: 'f',
  kind: 'file',
  name: 'a.ts',
  detail: 'a.ts',
  token: '@a.ts',
  path: 'a.ts',
  serialized: 'a.ts',
};
/** Draft prose: no `@`, so the only token is the one the test places. */
const prose = fc
  .array(fc.constantFrom('a', ' ', '  ', '\n', '    ', ',', 'é'), { maxLength: 30 })
  .map((p) => p.join(''));

test('removing a chip changes nothing but the chip and the spaces after it', async () => {
  await fc.assert(
    fc.property(prose, prose, fc.nat(80), (head, tail, at) => {
      const text = `${head} @a.ts ${tail}`;
      const caret = Math.min(at, text.length);
      const cut = cutReferenceToken(text, chip, caret);
      assert.equal(cut.text, `${head} ${tail.replace(/^ +/, '')}`);
      // The caret keeps the character that was after it.
      if (caret <= head.length) assert.equal(cut.caret, caret);
      assert.ok(cut.caret >= 0 && cut.caret <= cut.text.length);
    }),
  );
});

test('pasting or typing beside a chip never dissolves it', async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 12 }), fc.boolean(), (chunk, after) => {
      fc.pre(!chunk.includes('@'));
      const text = 'see @a.ts now';
      const at = after ? 'see @a.ts'.length : 'see '.length;
      const next = spliceBesideChips(text, segmentPromptText(text, [chip]), { start: at, end: at }, chunk);
      assert.ok(
        segmentPromptText(next.text, [chip]).some((s) => s.kind === 'reference'),
        next.text,
      );
      assert.equal(next.text.slice(next.caret - chunk.length, next.caret), chunk);
    }),
  );
});

test('the caret stays with the text around it when something else is removed', async () => {
  await fc.assert(
    fc.property(fc.string(), fc.string({ minLength: 1 }), fc.string(), fc.nat(), (head, gone, tail, at) => {
      const before = `${head}${gone}${tail}`;
      const after = `${head}${tail}`;
      const caret = at % (before.length + 1);
      const carried = carryCaret(before, after, caret);
      assert.ok(carried >= 0 && carried <= after.length);
      if (caret <= head.length) assert.equal(carried, caret);
    }),
  );
  assert.equal(carryCaret('a @x.ts bcd', 'a bcd', 10), 4);
});

test("a chip's own @ opens no file search; typing past it does", () => {
  assert.equal(findMentionPaletteMatch('@a.ts', 5, [chip]), null);
  assert.equal(findMentionPaletteMatch('@a.ts', 3, [chip]), null);
  assert.equal(findMentionPaletteMatch('@a.tsx', 6, [chip])?.query, 'a.tsx');
  assert.equal(findMentionPaletteMatch('@a.ts @b', 8, [chip])?.query, 'b');
});
