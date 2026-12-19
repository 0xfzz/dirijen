import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FsFileEntry, Session } from '@dirijen/web-sdk';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MentionPalette,
  type MentionPaletteEntry,
  type MentionPaletteState,
} from '../src/client/composer/mention-palette.tsx';
import type { MentionSourceContext } from '../src/client/composer/mention-sources.ts';
import { BUILTIN_MENTION_SOURCES, findMentionPaletteMatch } from '../src/client/composer/mention-sources.ts';

const DIRECTORY: FsFileEntry = {
  name: 'composer',
  relPath: 'packages/web/src/client/composer',
  mentionPath: 'packages/web/src/client/composer/',
  fullPath: '/workspace/repo/packages/web/src/client/composer',
  kind: 'directory',
};

const FILE: FsFileEntry = {
  name: 'composer.tsx',
  relPath: 'packages/web/src/client/composer/composer.tsx',
  mentionPath: 'packages/web/src/client/composer/composer.tsx',
  fullPath: '/workspace/repo/packages/web/src/client/composer/composer.tsx',
  kind: 'file',
};

function paletteState(overrides: Partial<MentionPaletteState> = {}): MentionPaletteState {
  const dirEntry: MentionPaletteEntry = {
    key: 'files:dir',
    sourceId: 'files',
    group: 'Workspace',
    hint: 'files and folders',
    item: { kind: 'file', file: DIRECTORY },
    disabled: false,
    reference: null,
  };
  const fileEntry: MentionPaletteEntry = {
    key: 'files:file',
    sourceId: 'files',
    group: 'Workspace',
    hint: 'files and folders',
    item: { kind: 'file', file: FILE },
    disabled: false,
    reference: null,
  };
  return {
    open: true,
    loading: false,
    groups: [
      {
        id: 'files',
        label: 'Workspace',
        hint: 'files and folders',
        entries: [dirEntry, fileEntry],
      },
    ],
    entries: [dirEntry, fileEntry],
    activeKey: 'files:dir',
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
    ...overrides,
  };
}

test('MentionPalette is files & folders only with folder rows and drill-in action', () => {
  const html = renderToStaticMarkup(React.createElement(MentionPalette, { palette: paletteState() }));
  assert.match(html, /Files &amp; folders/);
  assert.doesNotMatch(html, /Set up Agent Catalog|No catalog agents/);
  assert.match(html, /data-mention-kind="directory"/);
  assert.match(html, /data-mention-kind="file"/);
  assert.match(html, /composer\//);
  assert.match(html, /packages\/web\/src\/client/);
  assert.match(html, /aria-label="Browse composer folder"/);
  assert.match(html, /aria-label="Workspace files"/);

  const emptyHtml = renderToStaticMarkup(
    React.createElement(MentionPalette, {
      palette: paletteState({ groups: [], entries: [], activeKey: null }),
    }),
  );
  assert.match(emptyHtml, /No matching files or folders\./);
  assert.doesNotMatch(emptyHtml, /Set up Agent Catalog/);
});

test('built-in @ palette registers only files and maps folder entries to directory references', async () => {
  assert.deepEqual(
    BUILTIN_MENTION_SOURCES.map((source) => source.id),
    ['files'],
  );
  const source = BUILTIN_MENTION_SOURCES[0];
  assert.ok(source);
  const match = findMentionPaletteMatch('inspect @comp', 13);
  assert.ok(match);
  assert.equal(match.prefix, 'plain');
  assert.equal(match.term, 'comp');

  let requested: Parameters<NonNullable<MentionSourceContext['client']['fsFiles']>>[0] | undefined;
  const context: MentionSourceContext = {
    client: {
      fsFiles: async (opts) => {
        requested = opts;
        return { root: '/workspace/repo', query: opts.q ?? '', files: [DIRECTORY, FILE], truncated: false };
      },
    },
    session: { cwd: '/workspace/repo', workspaceId: 'ws_1' } as unknown as Session,
    search: async () => [],
  };
  const items = await source.load(match, context);
  assert.equal(requested?.includeDirs, true);
  assert.equal(requested?.limit, 16);
  assert.equal(items.length, 2);

  const directoryRef = source.itemToReference(items[0] as (typeof items)[number], match);
  assert.ok(directoryRef);
  assert.equal(directoryRef.kind, 'directory');
  assert.equal(directoryRef.name, 'composer/');
  assert.equal(directoryRef.path, '/workspace/repo/packages/web/src/client/composer/');
  assert.equal(directoryRef.token, '@packages/web/src/client/composer/');

  const fileRef = source.itemToReference(items[1] as (typeof items)[number], match);
  assert.ok(fileRef);
  assert.equal(fileRef.kind, 'file');
  assert.equal(fileRef.token, '@packages/web/src/client/composer/composer.tsx');
});
