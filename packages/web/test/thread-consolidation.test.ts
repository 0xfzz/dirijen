/**
 * T09-04 characterization tests for thread/composer helper consolidation:
 * redaction parity, synthetic prompt text, layout constants, plan line splits,
 * pane cap single-source, and mention palette labels with plugin groups.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type FsFileEntry, MAX_WORKSPACE_PANE_SESSIONS, type Session } from '@dirijen/web-sdk';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parsePlanSteps } from '../src/client/attention/plan-card.tsx';
import { overlayMaxHeightForAnchor } from '../src/client/composer/composer-constants.ts';
import {
  MentionPalette,
  type MentionPaletteEntry,
  type MentionPaletteState,
} from '../src/client/composer/mention-palette.tsx';
import { BUILTIN_MENTION_SOURCES, findMentionPaletteMatch } from '../src/client/composer/mention-sources.ts';
import {
  sanitizeCacheValue,
  sanitizeMessageForCache,
  sanitizeMessagesForCache,
} from '../src/client/thread/offline-sanitize.ts';
import { MAX_OPEN_PANES, paneWithMember } from '../src/client/thread/panes.ts';
import { isSyntheticPromptText, SYNTHETIC_PROMPT_TEXTS } from '../src/client/thread/synthetic-text.ts';

const fileEntry: FsFileEntry = {
  name: 'a.ts',
  relPath: 'src/a.ts',
  mentionPath: 'src/a.ts',
  fullPath: '/workspace/repo/src/a.ts',
  kind: 'file',
};

test('offline sanitizer redacts inline media/base64 and truncates oversized payloads', () => {
  assert.equal(sanitizeCacheValue('data:image/png;base64,AAAA'), '[inline media omitted]');
  assert.equal(sanitizeCacheValue('A'.repeat(512)), '[base64 omitted]');
  assert.equal(
    sanitizeCacheValue(`before data:image/png;base64,${'A'.repeat(24)} after`),
    'before [inline media omitted] after',
  );
  assert.equal(sanitizeCacheValue('mediaId://abc'), 'mediaId://abc');
  const oversized = 'word '.repeat(4_001);
  assert.equal(sanitizeCacheValue(oversized), `${oversized.slice(0, 16_000)}\n[truncated for offline cache]`);
  assert.deepEqual(sanitizeCacheValue({ nested: { value: 'data:text/plain;base64,AAAA' } }), {
    nested: { value: '[inline media omitted]' },
  });
});

test('offline message sanitizer preserves message shape while redacting and bounding', () => {
  const message = {
    id: 'msg_1',
    sessionId: 'ses_1',
    seq: 1,
    at: 1,
    role: 'assistant',
    blocks: [
      { type: 'text', text: 'data:image/png;base64,AAAA' },
      { type: 'text', text: 'kept' },
    ],
  } as never;
  const sanitized = sanitizeMessageForCache(message);
  assert.equal(sanitized.id, 'msg_1');
  assert.deepEqual(sanitized.blocks, [
    { type: 'text', text: '[inline media omitted]' },
    { type: 'text', text: 'kept' },
  ]);
  assert.equal(sanitizeMessagesForCache([message])[0]?.blocks[1]?.type, 'text');
  assert.equal(sanitizeCacheValue('data:image/png;base64,AAAA'), '[inline media omitted]');
});

test('synthetic prompt text helpers recognize all server markers and trim whitespace', () => {
  assert.deepEqual(
    [...SYNTHETIC_PROMPT_TEXTS],
    [
      'See attached.',
      'See referenced session.',
      'See referenced context.',
      'See delegation mentions.',
      'See delegation targets.',
    ],
  );
  for (const marker of SYNTHETIC_PROMPT_TEXTS) {
    assert.equal(isSyntheticPromptText(marker), true);
    assert.equal(isSyntheticPromptText(`  ${marker}  `), true);
  }
  assert.equal(isSyntheticPromptText('See attached'), false);
  assert.equal(isSyntheticPromptText('Real prompt'), false);
});

test('composer overlay sizing clamps to its shared height bands', () => {
  assert.equal(overlayMaxHeightForAnchor(1_000), 352);
  assert.equal(overlayMaxHeightForAnchor(200), 136);
  assert.equal(overlayMaxHeightForAnchor(100), 120);
});

test('plan step parsing handles CRLF and trailing newlines through the shared splitter', () => {
  assert.deepEqual(parsePlanSteps('1. One\r\n2. Two\r\n'), ['One', 'Two']);
  assert.deepEqual(parsePlanSteps('- Alpha\n* Beta\n'), ['Alpha', 'Beta']);
  assert.equal(parsePlanSteps('Prose one.\r\nProse two.'), null);
});

test('pane cap is single-sourced from the SDK contract and enforced by membership', () => {
  assert.equal(MAX_OPEN_PANES, MAX_WORKSPACE_PANE_SESSIONS);
  assert.equal(MAX_OPEN_PANES, 4);
  const session = { id: 'ses_1', adapterId: 'a', state: 'idle', updatedAt: 1 } as unknown as Session;
  assert.equal(BUILTIN_MENTION_SOURCES[0]?.id, 'files');
  const mentionText = `open @${fileEntry.mentionPath}`;
  assert.ok(findMentionPaletteMatch(mentionText, mentionText.length) !== null);
  const fullPane = {
    id: 'pane_1',
    name: 'Full',
    workspaceId: 'ws_1',
    createdAt: 1,
    sessionIds: ['s1', 's2', 's3', 's4'],
    settings: { template: 'grid-2x2' as const, slots: ['s1', 's2', 's3', 's4'] },
  };
  assert.equal(paneWithMember(fullPane, 's5'), null);
  const { settings: _settings, ...paneWithoutSettings } = fullPane;
  assert.equal(
    paneWithMember({ ...paneWithoutSettings, sessionIds: ['s1'] }, 's2')?.sessionIds.join(','),
    's1,s2',
  );
  // Keep the tenant session fixture referenced for type-inference sanity.
  assert.equal(session.id, 'ses_1');
});

test('mention palette labels reflect plugin groups instead of claiming files-only', () => {
  const pluginEntry: MentionPaletteEntry = {
    key: 'plugin:1',
    sourceId: 'plugin',
    group: 'Plugin',
    hint: 'plugin items',
    item: { kind: 'plugin', providerId: 'plugin', item: { value: 1 } },
    disabled: false,
    reference: null,
  };
  const base: MentionPaletteState = {
    open: true,
    loading: false,
    groups: [{ id: 'plugin', label: 'Plugin', hint: 'plugin items', entries: [pluginEntry] }],
    entries: [pluginEntry],
    activeKey: pluginEntry.key,
    errors: [],
    match: { start: 0, end: 1, query: '', prefix: 'plain', term: '' },
    query: '',
    setActiveKey: () => {},
    accept: () => {},
    drillIntoDirectory: () => {},
    retry: () => {},
    dismiss: () => {},
    reset: () => {},
    handleKeyDown: () => false,
  };
  const html = renderToStaticMarkup(h(MentionPalette, { palette: base }));
  assert.match(html, /aria-label="Mentions"/);
  assert.match(html, /Files &amp; mentions/);

  const emptyPlugin = renderToStaticMarkup(
    h(MentionPalette, {
      palette: {
        ...base,
        groups: [{ id: 'plugin', label: 'Plugin', hint: 'plugin items', entries: [] }],
        entries: [],
        activeKey: null,
      },
    }),
  );
  assert.match(emptyPlugin, /No matching mentions\./);
  assert.doesNotMatch(emptyPlugin, /No matching files or folders\./);
});
