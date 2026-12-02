import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPapaCsvParser, parseCsvRows } from '../src/client/lib/engines/csv.ts';
import { buildExpandedRows, buildSplitPairs, createJsDiffEngine } from '../src/client/lib/engines/diff.ts';
import { createSpeedHighlightEngine } from '../src/client/lib/engines/highlight.ts';
import { createMarkedLexer, isFileUrl, isSafeHttpUrl } from '../src/client/lib/engines/markdown.ts';

test('CsvParser adapter handles quoted commas, escaped quotes, TSV, trailing newline, and maxRows', () => {
  const parser = createPapaCsvParser();
  assert.deepEqual(parser.parseRows(''), []);

  const csv = 'name,note\n"Alice, A.","said ""hi"""\nBob,plain\n';
  assert.deepEqual(parser.parseRows(csv, { delimiter: ',' }), [
    ['name', 'note'],
    ['Alice, A.', 'said "hi"'],
    ['Bob', 'plain'],
  ]);

  assert.deepEqual(parseCsvRows('col1\tcol2\n1\t2\n3\t4\n', { delimiter: '\t', maxRows: 2 }), [
    ['col1', 'col2'],
    ['1', '2'],
  ]);
});

test('DiffEngine adapter parses multi-file patches, renames, /dev/null files, and line diffs', () => {
  const engine = createJsDiffEngine();

  const patch = [
    'diff --git a/old.ts b/new.ts',
    'similarity index 90%',
    'rename from old.ts',
    'rename to new.ts',
    '--- a/old.ts',
    '+++ b/new.ts',
    '@@ -1,2 +1,2 @@',
    '-export const x = 1;',
    '+export const x = 2;',
    ' export const y = 3;',
    'diff --git a/added.txt b/added.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/added.txt',
    '@@ -0,0 +1,1 @@',
    '+hello world',
  ].join('\n');

  const files = engine.parseGitPatches(patch);
  assert.equal(files.length, 2);
  assert.equal(files[0]?.name, 'new.ts');
  assert.equal(files[0]?.prevName, 'old.ts');
  assert.equal(files[1]?.name, 'added.txt');
  assert.equal(files[1]?.prevName, undefined);

  const pairs = buildSplitPairs(files[0]?.hunks[0]?.rows ?? []);
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0]?.left?.text, 'export const x = 1;');
  assert.equal(pairs[0]?.right?.text, 'export const x = 2;');

  const firstHunk = files[0]?.hunks[0];
  assert.ok(firstHunk);
  const expanded = buildExpandedRows({
    direction: 'below',
    count: 1,
    hunk: firstHunk,
    oldLines: ['export const x = 1;', 'export const y = 3;', 'export const z = 4;'],
    newLines: ['export const x = 2;', 'export const y = 3;', 'export const z = 4;'],
  });
  assert.equal(expanded.length, 1);
  assert.equal(expanded[0]?.text, 'export const z = 4;');

  const unified = engine.parseUnifiedDiff(
    'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -3,2 +3,2 @@\n-old\n+new\n same',
  );
  assert.equal(unified[0]?.kind, 'meta');
  assert.equal(unified.find((l) => l.kind === 'hunk')?.kind, 'hunk');
  assert.deepEqual(
    unified.filter((l) => l.kind === 'remove' || l.kind === 'add').map((l) => [l.kind, l.oldLine, l.newLine]),
    [
      ['remove', 3, undefined],
      ['add', undefined, 3],
    ],
  );

  const computed = engine.computeLineDiff('a\nb\n', 'a\nc\nd\n', 10);
  assert.deepEqual(
    computed.map((l) => [l.kind, l.text, l.oldLine, l.newLine]),
    [
      ['context', 'a', 10, 10],
      ['remove', 'b', 11, undefined],
      ['add', 'c', undefined, 11],
      ['add', 'd', undefined, 12],
    ],
  );

  const span = engine.changedSpanBetween('prefix-old-suffix', 'prefix-new-suffix');
  assert.deepEqual(span, { aStart: 7, aEnd: 10, bStart: 7, bEnd: 10 });

  const looseUnified = engine.parseUnifiedDiff(
    '@@ -1,3 +1,4 @@\n context\n-old()\n+new() {\n+  return 1;\n+}',
  );
  assert.equal(looseUnified[0]?.kind, 'hunk');
  assert.equal(looseUnified.filter((l) => l.kind === 'add').length, 3);
});

test('MarkdownLexer adapter parses GFM constructs, streaming fences, HTML tokens, and URL guards', () => {
  const lexer = createMarkedLexer();

  const streaming = lexer.lex('```ts\nconst n = 1;');
  assert.equal(streaming[0]?.type, 'code');

  const mixed = lexer.lex(
    '| H |\n|---|\n| v |\n\n- [x] task\n\n<script>alert(1)</script>\n\n[f](file:///a.ts)',
  );
  const types = mixed.map((t) => t.type);
  assert.ok(types.includes('table'));
  assert.ok(types.includes('list'));
  assert.ok(types.includes('html'));
  assert.ok(types.includes('paragraph'));

  assert.equal(isSafeHttpUrl('https://example.com/a?b=1'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isFileUrl('file:///repo/src/index.ts'), true);
  assert.equal(isFileUrl('https://example.com'), false);
});

test('HighlightEngine adapter resolves aliases, tokenizes code synchronously, and supports extra grammars', () => {
  const engine = createSpeedHighlightEngine({
    custom: [{ type: 'kwd', match: /\bMAGIC\b/g }],
  });

  assert.equal(engine.resolveLanguage('tsx'), 'ts');
  assert.equal(engine.resolveLanguage('zsh'), 'bash');
  assert.equal(engine.resolveLanguage('unknown-ext'), 'plain');
  assert.equal(engine.resolveLanguage('custom'), 'custom');

  const tsTokens = engine.tokenizeLine('export const count: number = 1;', 'tsx');
  assert.ok(tsTokens.some((t) => t.text === 'export' && t.kind === 'kwd'));
  assert.ok(tsTokens.some((t) => t.text === '1' && t.kind === 'num'));

  assert.equal(engine.classNameFor('var', 'json'), 'text-code-attribute');
  assert.equal(engine.classNameFor('var', 'html'), 'text-code-tag');
  assert.equal(engine.classNameFor('class', 'html'), 'text-code-attribute');

  const customTokens = engine.tokenizeLine('use MAGIC here', 'custom');
  assert.ok(customTokens.some((t) => t.text === 'MAGIC' && t.kind === 'kwd'));
});
