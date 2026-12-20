/**
 * Unit tests for Phase 5–6 plugin & adapter contracts:
 *   - `InspectorPanelPlugin` + generic `panel-pins.ts` policy
 *   - `FilePreviewAdapter` resolution order, `wantsText`, and fallback
 *   - `CompletionProvider` matching, filtering, and text/caret application
 *   - `ChangeExtractor` extensible pipeline override and fallback
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import {
  createSlashCommandProviderLogic,
  createWorkspaceFileProviderLogic,
  findMentionMatch,
  findSlashMatch,
  parentDirOf,
} from '../src/client/composer/completion-logic.ts';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  type FilePreviewAdapterSpec,
  kindLabel,
  unsupportedFilePreviewSpec,
} from '../src/client/files/previewers/registry-types.ts';
import {
  availableRightPanels,
  pinRightPanel,
  type RightPanelMeta,
  seedPinnedPanels,
  unpinRightPanel,
  visiblePinnedPanels,
} from '../src/client/panels/panel-pins.ts';
import {
  createInspectorPanelRegistry,
  type InspectorPanelPlugin,
} from '../src/client/panels/plugin-registry.ts';
import {
  type ChangeExtractor,
  defaultChangeExtractors,
  extractFileChangesFromToolCall,
} from '../src/client/transcript/file-change-parser.ts';

type CustomPanelId = 'metrics' | 'notes' | 'traces';

test('InspectorPanelRegistry and panel-pins resolve custom plugins cleanly', () => {
  const plugins: readonly InspectorPanelPlugin<CustomPanelId>[] = [
    {
      id: 'metrics',
      title: 'Metrics',
      description: 'Latency and throughput',
      sessionOnly: true,
      wide: true,
      ariaLabel: 'Metrics panel',
      renderIcon: () => null,
      renderBody: () => null,
    },
    {
      id: 'notes',
      title: 'Notes',
      description: 'Scratch notes',
      sessionOnly: false,
      ariaLabel: 'Notes panel',
      renderIcon: () => null,
      renderBody: () => null,
    },
    {
      id: 'traces',
      title: 'Traces',
      description: 'Event trace stream',
      sessionOnly: true,
      ariaLabel: 'Traces panel',
      renderIcon: () => null,
      renderBody: () => null,
    },
  ];

  const registry = createInspectorPanelRegistry(plugins);
  assert.equal(registry.plugins.length, 3);
  assert.equal(registry.get('metrics')?.title, 'Metrics');
  assert.equal(registry.isWide('metrics'), true);
  assert.equal(registry.isWide('notes'), false);

  // Without a session, session-only panel IDs fall back to the first global plugin ('notes').
  assert.equal(registry.resolveActiveId('metrics', false), 'notes');
  assert.equal(registry.resolveActiveId('metrics', true), 'metrics');
  assert.equal(registry.resolveActiveId('notes', false), 'notes');

  const metas: readonly RightPanelMeta<CustomPanelId>[] = plugins;
  assert.deepEqual(
    availableRightPanels(false, metas).map((p) => p.id),
    ['notes'],
  );
  assert.deepEqual(
    availableRightPanels(true, metas).map((p) => p.id),
    ['metrics', 'notes', 'traces'],
  );

  // Custom panel catalog filters unknown saved IDs and preserves valid custom pins.
  assert.deepEqual(seedPinnedPanels(['metrics', 'unknown', 'notes'], metas), ['metrics', 'notes']);

  const added = pinRightPanel(['metrics'], 'traces', metas);
  assert.equal(added.ok, true);
  if (added.ok) {
    assert.deepEqual(added.pinned, ['metrics', 'traces']);
    assert.deepEqual(unpinRightPanel(added.pinned, 'metrics', metas), ['traces']);
  }

  // Compact limit keeps active pinned panel visible in the bar.
  const compactVisible = visiblePinnedPanels(['metrics', 'notes', 'traces'], true, 'traces', 2, metas);
  assert.deepEqual(
    compactVisible.map((p) => p.id),
    ['metrics', 'traces'],
  );
});

test('FilePreviewRegistry matches built-in specs, custom overrides, and fallback', () => {
  const registry = createFilePreviewRegistry(
    Object.values(defaultFilePreviewSpecs),
    unsupportedFilePreviewSpec,
  );

  assert.equal(registry.resolve({ path: 'a.png', name: 'a.png', fileKind: 'image' }).id, 'image');
  assert.equal(registry.resolve({ path: 'a.mp3', name: 'a.mp3', fileKind: 'audio' }).id, 'media');
  assert.equal(registry.resolve({ path: 'a.mp4', name: 'a.mp4', fileKind: 'video' }).id, 'media');
  assert.equal(registry.resolve({ path: 'a.pdf', name: 'a.pdf', fileKind: 'pdf' }).wantsText, false);
  assert.equal(registry.resolve({ path: 'a.ts', name: 'a.ts', fileKind: 'text' }).wantsText, true);
  assert.equal(registry.resolve({ path: 'a.csv', name: 'a.csv', fileKind: 'csv' }).id, 'csv');
  assert.equal(
    registry.resolve({ path: 'README.md', name: 'README.md', fileKind: 'markdown' }).id,
    'markdown',
  );
  assert.equal(
    registry.resolve({ path: 'deck.pptx', name: 'deck.pptx', fileKind: 'presentation' }).id,
    'unsupported',
  );
  assert.equal(registry.resolve({ path: 'blob.bin', name: 'blob.bin', fileKind: 'binary' }).wantsText, false);

  // First matching registered adapter wins (OCP extension point).
  const customCsv: FilePreviewAdapterSpec = {
    id: 'tsv-special',
    wantsText: true,
    supports: (file) => file.name.endsWith('.tsv'),
  };
  const extended = createFilePreviewRegistry(
    [customCsv, ...Object.values(defaultFilePreviewSpecs)],
    unsupportedFilePreviewSpec,
  );
  assert.equal(extended.resolve({ path: 'data.tsv', name: 'data.tsv', fileKind: 'csv' }).id, 'tsv-special');

  assert.equal(formatFileSize(undefined, { empty: '—', preciseKb: true }) ?? '—', '—');
  assert.equal(formatFileSize(512, { empty: '—', preciseKb: true }) ?? '—', '512 B');
  assert.equal(formatFileSize(2048, { empty: '—', preciseKb: true }) ?? '—', '2.0 KB');
  assert.equal(formatFileSize(3 * 1024 * 1024, { empty: '—', preciseKb: true }) ?? '—', '3.0 MB');
  assert.equal(kindLabel('csv'), 'CSV');
  assert.equal(kindLabel('binary'), 'Binary');
});

test('CompletionProvider logic matches @mentions and /commands and applies edits cleanly', async () => {
  assert.equal(findMentionMatch('email@domain', 12), null);
  assert.deepEqual(findMentionMatch('open (@src/ap', 13), { start: 6, end: 13, query: 'src/ap' });
  assert.equal(findSlashMatch('/help me', true), null);
  assert.equal(findSlashMatch('/help', false), null);
  assert.deepEqual(findSlashMatch('/Rev', true), { start: 0, end: 4, query: 'rev' });
  assert.equal(parentDirOf('src/client/app.ts'), 'src/client');
  assert.equal(parentDirOf('app.ts'), '');

  const slash = createSlashCommandProviderLogic([
    { name: 'help', description: 'Show command reference' },
    { name: 'review', description: 'Inspect current diff', input: { hint: '<ref>' } },
  ]);

  const slashMatch = slash.match('/diff', 5);
  assert.ok(slashMatch);
  const slashItems = await slash.loadItems(slashMatch);
  assert.deepEqual(
    slashItems.map((c) => c.name),
    ['review'],
  );
  assert.equal(slash.shouldAcceptTabOrEnter?.(slashItems[0]!, '/diff'), true);
  assert.equal(slash.shouldAcceptTabOrEnter?.(slashItems[0]!, '/review'), false);
  assert.deepEqual(slash.apply(slashItems[0]!, slashMatch, '/diff'), { text: '/review ', caret: 8 });
  assert.deepEqual(slash.apply({ name: 'help', description: '' }, slashMatch, '/h'), {
    text: '/help',
    caret: 5,
  });

  let observedQuery = '';
  const requestedParams: Array<{ cwd: string; q?: string; workspaceId?: string; limit?: number }> = [];
  const fileProvider = createWorkspaceFileProviderLogic(
    {
      async fsFiles(params) {
        requestedParams.push(params);
        return {
          root: '/repo',
          truncated: false,
          query: params.q ?? '',
          files: [
            {
              name: 'app.ts',
              relPath: 'src/app.ts',
              fullPath: '/repo/src/app.ts',
              mentionPath: 'src/app.ts',
            },
          ],
        };
      },
    },
    { cwd: '/repo', workspaceId: 'ws_1' },
    (q) => {
      observedQuery = q;
    },
  );

  const mentionMatch = fileProvider.match('check @app later', 10);
  assert.ok(mentionMatch);
  const files = await fileProvider.loadItems(mentionMatch);
  assert.equal(observedQuery, 'app');
  assert.deepEqual(requestedParams[0], { cwd: '/repo', workspaceId: 'ws_1', q: 'app', limit: 12 });
  // Next character is space, so no duplicate space is inserted.
  assert.deepEqual(fileProvider.apply(files[0]!, mentionMatch, 'check @app later'), {
    text: 'check @src/app.ts later',
    caret: 17,
  });

  const disabledProvider = createWorkspaceFileProviderLogic(
    {
      async fsFiles() {
        throw new Error('should not be called');
      },
    },
    undefined,
  );
  assert.equal(disabledProvider.match('check @app', 10), null);
});

test('extractFileChangesFromToolCall supports custom ChangeExtractor plugins and non-file bypasses', () => {
  const customExtractor: ChangeExtractor = {
    id: 'custom-notebook-edit',
    extract(ctx) {
      if (ctx.block.name !== 'notebook_edit') return [];
      return [
        {
          path: ctx.fallbackPath ?? 'notebook.ipynb',
          mode: 'edit',
          language: 'json',
          diffLines: [{ kind: 'add', text: '# cell updated' }],
          addedLines: 1,
          removedLines: 0,
        },
      ];
    },
  };

  const pipeline: readonly ChangeExtractor[] = [customExtractor, ...defaultChangeExtractors];
  const notebookChanges = extractFileChangesFromToolCall(
    {
      type: 'tool_call',
      id: 'tc_1',
      name: 'notebook_edit',
      status: 'pending',
      title: 'Edit analysis.ipynb',
    },
    pipeline,
  );
  assert.equal(notebookChanges.length, 1);
  assert.equal(notebookChanges[0]?.path, 'analysis.ipynb');
  assert.equal(notebookChanges[0]?.addedLines, 1);

  // Non-file tools still short-circuit even with custom extractors registered.
  const bashChanges = extractFileChangesFromToolCall(
    {
      type: 'tool_call',
      id: 'tc_2',
      name: 'bash',
      status: 'pending',
      input: { path: 'ignored.ts' },
    },
    pipeline,
  );
  assert.deepEqual(bashChanges, []);
});
