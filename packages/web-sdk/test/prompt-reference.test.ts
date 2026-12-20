import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildPromptReference,
  composePromptWithReferences,
  insertReferenceToken,
  moveReferenceToken,
  orderPromptReferences,
  relativeReferencePath,
  removeReferenceToken,
  segmentPromptText,
  uniqueReference,
} from '../src/contracts/prompt-reference.ts';
import { formatPromptReferencesContext } from '../src/contracts/prompt-reference-kinds.ts';

test('plugin-defined references retain serialized context and generic data', () => {
  const serialized =
    '<dirijen_widget title="Checkout" count="2">\n  <widget-image path=".ansambel/attachments/att_1-shot.png" />\n</dirijen_widget>';
  const ref = buildPromptReference({
    kind: 'widget',
    label: 'Checkout',
    detail: 'Checkout · https://example.com/checkout',
    path: '.ansambel/attachments/att_1-shot.png',
    serialized,
    data: { title: 'Checkout', count: 2, previewUrl: '/api/attachments/att_1' },
  });
  assert.ok(ref);
  assert.equal(ref.kind, 'widget');
  assert.equal(ref.name, 'Checkout');
  assert.equal(ref.token, '@widget:Checkout');
  assert.equal(ref.serialized, serialized);
  assert.deepEqual(ref.data, {
    title: 'Checkout',
    count: 2,
    previewUrl: '/api/attachments/att_1',
  });
  assert.match(composePromptWithReferences('check it', [ref]), /<dirijen_widget/);
  assert.equal(
    buildPromptReference({ kind: 'widget', label: ' ', path: '', serialized, data: { a: 1 } }),
    null,
  );
});

test('session references build an @session: token with excerpt and round-trip through compose', () => {
  const ref = buildPromptReference({
    kind: 'session',
    label: 'Fix auth bug',
    sessionId: 'ses_example123',
    adapterId: 'adapter-example',
    excerpt: 'Decided to rotate the token store.',
  });
  assert.ok(ref);
  assert.equal(ref.kind, 'session');
  assert.equal(ref.name, 'Fix auth bug');
  assert.equal(ref.token, '@session:Fix auth bug');
  assert.equal(ref.path, 'Fix auth bug');
  assert.equal(ref.sessionId, 'ses_example123');
  assert.equal(ref.adapterId, 'adapter-example');
  assert.equal(ref.excerpt, 'Decided to rotate the token store.');
  assert.equal(ref.snippet, 'Decided to rotate the token store.');
  assert.match(ref.detail, /^Fix auth bug \(session ses_example123, adapter-example\)$/);
  assert.match(ref.serialized, /Decided to rotate the token store\./);

  const inserted = insertReferenceToken('Continue', ref, 8);
  assert.equal(inserted.text, 'Continue @session:Fix auth bug ');

  const composed = composePromptWithReferences(inserted.text, [ref]);
  assert.match(
    composed,
    /^Continue Fix auth bug\n\nFix auth bug \(session ses_example123, adapter-example\)/,
  );
  assert.match(composed, /Decided to rotate the token store\./);
  // The bare `@session:` token never survives into the composed prompt.
  assert.ok(!composed.includes('@session:'));

  const removed = removeReferenceToken(inserted.text, ref);
  assert.equal(removed.trim(), 'Continue');
});

test('session references require a sessionId and carry no excerpt when none is given', () => {
  assert.equal(buildPromptReference({ kind: 'session', label: 'No pointer' }), null);
  assert.equal(buildPromptReference({ kind: 'session', label: 'Blank pointer', sessionId: '  ' }), null);
  const bare = buildPromptReference({
    kind: 'session',
    label: 'Bare mention',
    name: 'Bare',
    sessionId: 'ses_bare',
  });
  assert.ok(bare);
  assert.equal(bare.name, 'Bare');
  assert.equal(bare.excerpt, undefined);
  assert.equal(bare.adapterId, undefined);
  assert.equal(bare.serialized, 'Bare mention (session ses_bare)');
  assert.equal(
    composePromptWithReferences('Bare mention', [bare]),
    'Bare mention\n\nBare mention (session ses_bare)',
  );
});

test('session references uniquify tokens and keep file references unchanged', () => {
  const first = buildPromptReference({
    kind: 'session',
    label: 'Same title',
    sessionId: 'ses_one',
  });
  const second = buildPromptReference({
    kind: 'session',
    label: 'Same title',
    sessionId: 'ses_two',
  });
  assert.ok(first && second);
  const unique = uniqueReference([first], second);
  assert.equal(unique.token, '@session:Same title#2');

  const fileRef = buildPromptReference({
    kind: 'file',
    label: '/repo/src/app.ts',
    range: { start: 10, end: 12 },
  });
  assert.ok(fileRef);
  assert.equal(fileRef.token, '@app.ts:10-12');
  assert.equal(fileRef.sessionId, undefined);
});

test('moveReferenceToken relocates an inline mention cleanly without duplicating it', () => {
  const fileRef = buildPromptReference({
    kind: 'selection',
    label: '/workspace/src/app.ts',
    range: { start: 4, end: 9 },
    text: 'const x = 1;',
  });
  assert.ok(fileRef);

  const inserted = moveReferenceToken('Compare and fix', fileRef, 7);
  assert.equal(inserted.text, 'Compare @app.ts:4-9 and fix');

  // Move it from the middle to the end.
  const movedEnd = moveReferenceToken(inserted.text, fileRef, inserted.text.length);
  assert.equal(movedEnd.text, 'Compare and fix @app.ts:4-9 ');

  // Move it back to the start.
  const movedStart = moveReferenceToken(movedEnd.text, fileRef, 0);
  assert.equal(movedStart.text.trimEnd(), '@app.ts:4-9 Compare and fix');
});

test('orderPromptReferences and formatPromptReferencesContext honor inline order and format structured context', () => {
  const first = buildPromptReference({
    kind: 'file',
    label: '/workspace/src/first.ts',
  });
  const second = buildPromptReference({
    kind: 'selection',
    label: '/workspace/src/second.ts',
    range: { start: 10, end: 12 },
    text: 'export function run() {}',
  });
  const sessionRef = buildPromptReference({
    kind: 'session',
    label: 'Prior work',
    sessionId: 'ses_1',
  });
  assert.ok(first && second && sessionRef);

  assert.equal(relativeReferencePath('/workspace/src/second.ts', '/workspace'), 'src/second.ts');

  // Inline `second` before `first` in the prompt orders `[1] second` before `[2] first`.
  const ordered = orderPromptReferences('Inspect @second.ts:10-12 and @first.ts', [
    first,
    sessionRef,
    second,
  ]);
  assert.deepEqual(
    ordered.map((r) => r.id),
    [second.id, first.id, sessionRef.id],
  );

  const formatted = formatPromptReferencesContext(ordered, { cwd: '/workspace' });
  assert.ok(formatted);
  assert.match(
    formatted,
    /^<dirijen_referenced_context note="[^"]+">\n<reference index="1" kind="selection" name="second\.ts:10-12" path="src\/second\.ts" absolute-path="[^"]+" start="10" end="12">\n\[1\] Code selection: src\/second\.ts:10-12/,
  );
  assert.match(
    formatted,
    /<reference index="2" kind="file" name="first\.ts" path="src\/first\.ts" absolute-path="[^"]+">/,
  );
  assert.match(formatted, /export function run\(\) \{\}/);
  assert.match(formatted, /\[2\] File: src\/first\.ts/);
  assert.doesNotMatch(formatted, /Prior work/);
});

test('directory references preserve trailing slashes, dedupe, and serialize as folder context', () => {
  const directory = buildPromptReference({
    kind: 'directory',
    label: '/workspace/repo/src/',
    name: 'src/',
    token: '@src/',
  });
  assert.ok(directory);
  assert.equal(directory.kind, 'directory');
  assert.equal(directory.name, 'src/');
  assert.equal(directory.token, '@src/');
  assert.equal(relativeReferencePath('/workspace/repo/src/', '/workspace/repo'), 'src/');
  assert.equal(relativeReferencePath('/workspace/repo/src//', '/workspace/repo'), 'src/');
  assert.equal(relativeReferencePath('/workspace/repo/', '/workspace/repo'), 'repo/');

  const derived = buildPromptReference({ kind: 'directory', label: '/workspace/repo/docs/' });
  assert.ok(derived);
  assert.equal(derived.name, 'docs/');
  assert.equal(derived.token, '@docs/');

  const unique = uniqueReference([directory], directory);
  assert.equal(unique.token, '@src/#2');
  const composed = composePromptWithReferences('Inspect @src/ carefully', [directory]);
  assert.match(composed, /^Inspect src\/ carefully/);
  assert.doesNotMatch(composed, /@src\//);

  const context = formatPromptReferencesContext(
    [
      directory,
      {
        ...directory,
        id: 'dir_nested',
        name: 'composer/',
        path: '/workspace/repo/src/client/composer/',
        token: '@src/client/composer/',
      },
    ],
    { cwd: '/workspace/repo' },
  );
  assert.ok(context);
  assert.match(context, /folders/);
  assert.match(
    context,
    /<reference index="1" kind="directory" name="src\/" path="src\/" absolute-path="\/workspace\/repo\/src\/">/,
  );
  assert.match(context, /\[1\] Directory: src\//);
  assert.match(context, /\[2\] Directory: src\/client\/composer\//);
  assert.doesNotMatch(context, /\/\//);
});

test('segmentPromptText splits inline prose and multiple mention kinds in exact order', () => {
  const fileRef = buildPromptReference({
    kind: 'file',
    label: '/workspace/src/app.ts',
    token: '@src/app.ts',
  });
  const sessionRef = buildPromptReference({
    kind: 'session',
    label: 'Auth bug',
    sessionId: 'ses_7',
    token: '@session:Auth-bug',
  });
  assert.ok(fileRef && sessionRef);
  const segs = segmentPromptText('i want this @src/app.ts and @session:Auth-bug to be clean', [
    sessionRef,
    fileRef,
  ]);
  assert.deepEqual(
    segs.map((s) => (s.kind === 'text' ? ['text', s.text] : ['ref', s.reference.id])),
    [
      ['text', 'i want this '],
      ['ref', fileRef.id],
      ['text', ' and '],
      ['ref', sessionRef.id],
      ['text', ' to be clean'],
    ],
  );
});
