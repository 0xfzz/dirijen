/**
 * One `@` mention grammar across palette parsing, file/session completion
 * providers, trigger insertion, and directory drill-in. All paths share
 * tokenization boundaries and replacement/caret rules.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FsFileEntry, Session } from '@dirijen/web-sdk';
import {
  createSessionMentionProviderLogic,
  createWorkspaceFileProviderLogic,
  findMentionMatch,
  findSessionMentionMatch,
} from '../src/client/composer/completion-logic.ts';
import {
  directoryMentionToken,
  fileMentionToken,
  findMentionPaletteMatch,
  findSessionMentionTokens,
  insertMentionTrigger,
  parseMentionTokenAt,
  replaceMentionRange,
} from '../src/client/composer/mention/grammar.ts';
import { BUILTIN_MENTION_SOURCES } from '../src/client/composer/mention-sources.ts';

const SESSION = {
  id: 'ses_42',
  adapterId: 'alpha',
  cwd: '/workspace/repo',
  workspaceId: 'ws_1',
} as unknown as Session;

const FILE: FsFileEntry = {
  name: 'app.ts',
  relPath: 'src/app.ts',
  mentionPath: 'src/app.ts',
  fullPath: '/workspace/repo/src/app.ts',
  kind: 'file',
};

test('palette, file, and session matches tokenize the same @ span at word boundaries', () => {
  for (const [text, cursor, expected] of [
    ['hello @fi', 9, { start: 6, end: 9, query: 'fi' }],
    ['open (@src/app', 14, { start: 6, end: 14, query: 'src/app' }],
    ['"@fi', 4, { start: 1, end: 4, query: 'fi' }],
    ['after-space @', 13, { start: 12, end: 13, query: '' }],
  ] as const) {
    assert.deepEqual(parseMentionTokenAt(text, cursor), expected);
    assert.deepEqual(findMentionPaletteMatch(text, cursor), {
      ...expected,
      prefix: 'plain',
      term: expected.query,
    });
    if (!expected.query.startsWith('session:') && !expected.query.startsWith('ses_')) {
      assert.deepEqual(findMentionMatch(text, cursor), expected);
    }
  }
  assert.equal(findMentionPaletteMatch('email@example.com', 17), null);
  assert.equal(findMentionMatch('email@example.com', 17), null);
  assert.equal(findSessionMentionMatch('mail@ses_42', 11), null);

  assert.deepEqual(findSessionMentionMatch('ask @session:fix', 16), {
    start: 4,
    end: 16,
    query: 'session:fix',
  });
  assert.equal(findMentionMatch('ask @session:fix', 16), null);
  assert.equal(findMentionPaletteMatch('ask @session:fix', 16)?.query, 'session:fix');
});

test('mention replacement parity across file/session providers and palette range insertion', () => {
  const fileProvider = createWorkspaceFileProviderLogic(
    { fsFiles: async () => ({ root: '/workspace/repo', query: '', files: [], truncated: false }) },
    SESSION,
  );
  const fileMatch = fileProvider.match('open @src/app', 13);
  assert.ok(fileMatch !== null);
  const fileApplied = fileProvider.apply(FILE, fileMatch, 'open @src/app now');
  assert.deepEqual(fileApplied, replaceMentionRange('open @src/app now', 5, 13, '@src/app.ts'));
  assert.deepEqual(fileApplied, { text: 'open @src/app.ts now', caret: 16 });

  const sessionProvider = createSessionMentionProviderLogic(async () => []);
  const sessionMatch = sessionProvider.match('ask @session:au', 15);
  assert.ok(sessionMatch !== null);
  const sessionApplied = sessionProvider.apply(
    { sessionId: 'ses_42', adapterId: 'alpha', title: 'Fix auth bug' },
    sessionMatch,
    'ask @session:au',
  );
  assert.deepEqual(sessionApplied, {
    text: 'ask @session:Fix-auth-bug ',
    caret: 'ask @session:Fix-auth-bug '.length,
  });
  assert.deepEqual(sessionApplied, replaceMentionRange('ask @session:au', 4, 15, '@session:Fix-auth-bug'));

  // Existing trailing whitespace is preserved, no trailing whitespace is appended.
  assert.deepEqual(replaceMentionRange('ask @fi done', 4, 7, '@file.ts'), {
    text: 'ask @file.ts done',
    caret: 12,
  });

  // Directory drill-in shares range replacement with finalized tokens but opts out of trailing space.
  const directoryToken = directoryMentionToken('src/client/');
  assert.equal(directoryToken, '@src/client/');
  assert.deepEqual(replaceMentionRange('open @src/cli', 5, 13, directoryToken, { trailingSpace: false }), {
    text: 'open @src/client/',
    caret: 17,
  });
  assert.equal(fileMentionToken('src/app.ts/'), '@src/app.ts');
  assert.equal(directoryMentionToken('src/client'), '@src/client/');

  const source = BUILTIN_MENTION_SOURCES[0];
  assert.ok(source !== undefined);
  const reference = source.itemToReference(
    { kind: 'file', file: FILE },
    findMentionPaletteMatch('open @src', 9) as NonNullable<ReturnType<typeof findMentionPaletteMatch>>,
  );
  assert.equal(reference?.token, fileMentionToken(FILE.mentionPath));
});

test('mention trigger insertion adds the same boundary space rule as parsing', () => {
  assert.deepEqual(insertMentionTrigger('hello world', 11, '@'), {
    text: 'hello world @',
    caret: 13,
  });
  assert.deepEqual(insertMentionTrigger('open (', 6, '@'), { text: 'open (@', caret: 7 });
  assert.deepEqual(insertMentionTrigger('', 0, '@'), { text: '@', caret: 1 });
  assert.equal(parseMentionTokenAt(insertMentionTrigger('hello', 5, '@').text, 7)?.start, 6);
  assert.equal(
    findMentionPaletteMatch(insertMentionTrigger('"', 1, '@').text, 2)?.start,
    1,
    'quoted trigger remains parseable',
  );
});

test('session mention tokens still scan rendered prose with sentence punctuation tolerance', () => {
  const tokens = findSessionMentionTokens('see @session:ses_42. and @ses_99');
  assert.deepEqual(
    tokens.map((token) => ({ raw: token.raw, label: token.label, sessionId: token.sessionId })),
    [
      { raw: '@session:ses_42', label: 'ses_42', sessionId: 'ses_42' },
      { raw: '@ses_99', label: 'ses_99', sessionId: 'ses_99' },
    ],
  );
});
