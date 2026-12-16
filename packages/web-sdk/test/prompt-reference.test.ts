import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildPromptReference,
  composePromptWithReferences,
  insertReferenceToken,
  removeReferenceToken,
  uniqueReference,
} from '../src/contracts/prompt-reference.ts';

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
