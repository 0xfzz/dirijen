import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Pane, ToolFileChange } from '@dirijen/web-sdk';
import { describeError, WireError } from '@dirijen/web-sdk/client';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stringifyActivityData } from '../src/client/coordination/activity-view-parts.tsx';
import { coordinationErrorCopy } from '../src/client/coordination/coordination-target-errors.ts';
import { formatClockTime } from '../src/client/coordination/message-text.ts';
import {
  splitTextLines as perfSplitTextLines,
  tryFormatJson,
} from '../src/client/files/code-preview-perf.ts';
import { formatTokens } from '../src/client/lib/context-usage.ts';
import { lexMarkdown } from '../src/client/lib/engines/markdown.ts';
import { BoundedLruCache } from '../src/client/lib/lru-cache.ts';
import {
  MAX_OPEN_PANES,
  removeSessionFromPane,
  removeSessionsFromPane,
} from '../src/client/lib/pane-membership.ts';
import { redactInlineMediaText, stringifySafe } from '../src/client/lib/redaction.ts';
import { STORAGE_KEYS } from '../src/client/lib/storage-keys.ts';
import { formatClock as streamClock, stringifyWeakCached } from '../src/client/lib/stream-helpers.ts';
import { splitDiffLines, splitRawLines, splitTextLines } from '../src/client/lib/text-lines.ts';
import { FALLBACK_VIEWPORT_HEIGHT_PX } from '../src/client/lib/ui-geometry.ts';
import { COPY_FEEDBACK_MS } from '../src/client/lib/use-copy-feedback.ts';
import {
  attentionRequestSelector,
  focusAttentionRequestInDom,
} from '../src/client/panels/attention-focus.ts';
import {
  formatClock as logsClock,
  stringifyWeakCached as logsStringify,
} from '../src/client/panels/logs-helpers.ts';
import { refusalOf } from '../src/client/thread/controls/refusal.tsx';
import {
  splitLines as diffSplitLines,
  parseUnifiedDiff,
  summarizeDiffLines,
} from '../src/client/transcript/change-extractors/diff-lines.ts';
import { fileChangeEntryFromToolChange } from '../src/client/transcript/file-change-parser.ts';
import {
  blockMetadataForType,
  estimateBlockHeight,
  isActivityBlock,
} from '../src/client/transcript/index.ts';
import { incrementalLex } from '../src/client/transcript/markdown-cache.ts';
import { usageNumber } from '../src/client/transcript/status.ts';
import { ToolMediaGallery, workspaceImageUrl } from '../src/client/transcript/tool-bodies/media-gallery.tsx';
import { exitCodeBadgeVariant, parseExitFact } from '../src/client/transcript/tool-descriptors.ts';

test('bounded LRU hits refresh recency and respects entry/weight caps', () => {
  const cache = new BoundedLruCache<string, number>({ maxEntries: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.has('b'), false, 'least recently used entry evicted');
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);

  const weighted = new BoundedLruCache<string, string>({
    maxEntries: 10,
    maxWeight: 4,
    weigh: (key) => key.length,
  });
  weighted.set('aa', '1');
  weighted.set('bbb', '2');
  assert.equal(weighted.has('aa'), false);
  assert.equal(weighted.totalWeight, 3);
  weighted.set('123456', 'oversize');
  assert.equal(weighted.has('123456'), false);
  assert.equal(weighted.totalWeight, 3);
});

test('line splitters share CRLF normalization and trailing-newline semantics', () => {
  assert.deepEqual(perfSplitTextLines(''), ['']);
  assert.deepEqual(perfSplitTextLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(splitTextLines('a\rb\r'), ['a', 'b']);
  assert.deepEqual(splitRawLines('a\r\nb\r\n'), ['a', 'b', '']);
  assert.deepEqual(splitDiffLines(''), []);
  assert.deepEqual(diffSplitLines('a\r\nb\n'), ['a', 'b']);
  assert.deepEqual(diffSplitLines('one\n'), ['one']);
});

test('tab-indented link reference definitions force a full incremental lex', () => {
  const base =
    '# Link regex parity\n\nFirst paragraph has enough tokens.\n\nSecond paragraph follows.\n\nThird tail ends.';
  const prevTokens = lexMarkdown(base);
  const next = `${base}\n\n\t[tab-ref]: https://example.com/docs`;
  assert.deepEqual(incrementalLex({ text: base, tokens: prevTokens }, next), lexMarkdown(next));
});

test('usageNumber delegates to the canonical token formatter', () => {
  for (const value of [0, 999, 1000, 8400, 10_000, 125_000, 999_999, 1_000_000, 1_500_000]) {
    assert.equal(usageNumber(value), formatTokens(value));
  }
  assert.equal(usageNumber(1_000_000), '1M');
});

test('exit facts and badge tones have one parser', () => {
  assert.equal(parseExitFact([{ label: 'exit code', value: '2', mono: true }]), '2');
  assert.equal(parseExitFact([{ label: 'status code', value: '0' }]), '0');
  assert.equal(parseExitFact([{ label: 'cwd', value: '/workspace' }]), undefined);
  assert.equal(exitCodeBadgeVariant(' 0 '), 'success-subtle');
  assert.equal(exitCodeBadgeVariant('1'), 'destructive-subtle');
});

test('file changes from tool changes preserve create/edit/bare-diff behavior', () => {
  const create: ToolFileChange = {
    path: 'src/new.ts',
    change: 'create',
    unified: '+const a = 1;\n+const b = 2;',
    addedLines: 9,
  };
  const created = fileChangeEntryFromToolChange(create);
  assert.equal(created?.mode, 'write');
  assert.equal(created?.content, 'const a = 1;\nconst b = 2;');
  assert.equal(created?.addedLines, 9);

  const bare: ToolFileChange = {
    path: 'src/a.ts',
    change: 'edit',
    unified: '-old\n+new\n context',
  };
  const edited = fileChangeEntryFromToolChange(bare);
  assert.equal(edited?.mode, 'edit');
  assert.deepEqual(
    edited?.diffLines?.map((line) => [line.kind, line.text]),
    [
      ['remove', 'old'],
      ['add', 'new'],
      ['context', 'context'],
    ],
  );
  assert.equal(fileChangeEntryFromToolChange({ path: 'empty.ts', change: 'edit' }), undefined);
  assert.deepEqual(summarizeDiffLines(parseUnifiedDiff('@@ -1 +1 @@\n-old\n+new')), {
    addedLines: 1,
    removedLines: 1,
  });
});

test('redaction strips inline media/base64 before rendering or caching', () => {
  assert.equal(redactInlineMediaText('data:image/png;base64,AAAA'), '[inline media omitted]');
  assert.equal(redactInlineMediaText('A'.repeat(600)), '[base64 omitted]');
  assert.equal(
    redactInlineMediaText('before data:image/png;base64,AAAAAAAAAAAAAAAAAAAA after'),
    'before [inline media omitted] after',
  );
  assert.deepEqual(stringifySafe({ nested: ['data:image/png;base64,AAAA', 'ok'] }), {
    nested: ['[inline media omitted]', 'ok'],
  });
  assert.equal(stringifySafe({ a: { b: 1 } }, 12), '[truncated]');
});

test('pane membership helpers share the SDK pane cap and clear removed slots/focus', () => {
  assert.equal(MAX_OPEN_PANES, 4);
  const pane: Pane = {
    id: 'pane_1',
    name: 'Pair',
    sessionIds: ['s1', 's2'],
    createdAt: 1,
    settings: { template: 'cols-2', slots: ['s1', 's2'], maximizedSessionId: 's2' },
  };
  const removed = removeSessionFromPane(pane, 's2');
  assert.deepEqual(removed.sessionIds, ['s1']);
  assert.deepEqual(removed.settings?.slots, ['s1', null]);
  assert.equal(removed.settings?.maximizedSessionId, undefined);
  assert.equal(removeSessionFromPane(pane, 'missing'), pane);

  const multi = removeSessionsFromPane(pane, new Set(['s1', 's2']));
  assert.deepEqual(multi.sessionIds, []);
  assert.deepEqual(multi.settings?.slots, [null, null]);
  assert.equal(multi.settings?.maximizedSessionId, undefined);
});

test('client config constants remain centralized and compatibility values stable', () => {
  assert.equal(FALLBACK_VIEWPORT_HEIGHT_PX, 600);
  assert.equal(COPY_FEEDBACK_MS, 1500);
  assert.equal(STORAGE_KEYS.animations, 'dirijen-web:animations');
  assert.equal(STORAGE_KEYS.theme, 'dirijen-web:theme');
  assert.equal(STORAGE_KEYS.registeredTheme, 'dirijen-web:registered-theme');
  assert.equal(STORAGE_KEYS.filesSplit, 'dirijen-web:files-split:v1');
  assert.equal(STORAGE_KEYS.gitSplit, 'dirijen-web:git-split:v1');
  assert.equal(STORAGE_KEYS.promptDrafts, 'dirijen:session-drafts');
  assert.equal(STORAGE_KEYS.agentAvatars, 'dirijen.agent-avatars.v1');
  assert.equal(STORAGE_KEYS.crewPreferences, 'dirijen.crew.lifecycle.v1');
  assert.equal(STORAGE_KEYS.pinnedPanels, 'dirijen.pinnedPanels.v1');
  assert.equal(STORAGE_KEYS.lastTarget, 'dirijen:last-target');
  assert.equal(STORAGE_KEYS.paneSwipeMode, 'dirijen.paneSwipeMode.v1');
  assert.equal(STORAGE_KEYS.sessionTitles, 'dirijen:session-titles:v1');
  assert.equal(STORAGE_KEYS.collapsedWorkspaces, 'dirijen:collapsed-workspaces:v1');
});

test('describeError preserves WireError hints for human-facing errors and refusals', () => {
  const wire = new WireError(403, 'FORBIDDEN', 'Access denied', 'Ask an admin to grant access.');
  assert.equal(describeError(wire), 'Access denied — Ask an admin to grant access.');
  assert.equal(describeError(new WireError(500, 'INTERNAL', 'Boom')), 'Boom');
  assert.equal(describeError(new WireError(500, 'INTERNAL', 'Boom', '')), 'Boom');
  assert.equal(describeError(new Error('plain failure')), 'plain failure');
  assert.equal(describeError(new Error('plain failure'), 'fallback'), 'plain failure');
  assert.equal(describeError('raw failure'), 'raw failure');
  assert.equal(describeError('raw failure', 'fallback'), 'fallback');
  assert.deepEqual(refusalOf(wire), {
    code: 'FORBIDDEN',
    message: 'Access denied',
    hint: 'Ask an admin to grant access.',
    status: 403,
  });
  assert.equal(
    coordinationErrorCopy(new WireError(400, 'UNKNOWN_CODE', 'No luck', 'Try again')).message,
    'No luck — Try again',
  );
});

test('shared stream helpers replace the coordination duplicates and clocks agree', () => {
  assert.equal(logsClock, streamClock);
  assert.equal(logsStringify, stringifyWeakCached);
  assert.equal(stringifyActivityData, stringifyWeakCached);
  const ts = new Date(2026, 0, 2, 3, 4, 5, 6).getTime();
  assert.equal(streamClock(ts), '03:04:05.006');
  assert.equal(formatClockTime(ts), '03:04:05');
});

test('attention focus adapter accepts an injected document port without ambient DOM', () => {
  const scrolled: Array<{ behavior: string; block: string }> = [];
  const focused: Array<{ preventScroll?: boolean } | undefined> = [];
  const doc = {
    querySelector(selector: string) {
      assert.equal(selector, attentionRequestSelector('att_1'));
      return {
        scrollIntoView(options: { behavior: string; block: string }) {
          scrolled.push({ behavior: options.behavior, block: options.block });
        },
        querySelector(childSelector: string) {
          assert.match(childSelector, /button:not\(\[disabled\]\)/);
          return {
            focus(options?: { preventScroll?: boolean }) {
              focused.push(options);
            },
          };
        },
      };
    },
  };
  focusAttentionRequestInDom('att_1', doc);
  assert.deepEqual(scrolled, [{ behavior: 'smooth', block: 'center' }]);
  assert.deepEqual(focused, [{ preventScroll: true }]);
  focusAttentionRequestInDom('att_1', null);
  assert.equal(scrolled.length, 1);
});

test('pure transcript metadata is exported from the transcript index', () => {
  assert.equal(blockMetadataForType('text')?.type, 'text');
  assert.equal(estimateBlockHeight({ type: 'text', text: 'a\nb' }), 48);
  assert.equal(isActivityBlock({ type: 'text', text: 'hi' }), false);
  assert.equal(isActivityBlock({ type: 'tool_call', id: 't1', name: 'read', status: 'ok' }), true);
});

test('media gallery uses canonical size formatting and image classification', () => {
  assert.match(workspaceImageUrl('ses_1', 'shots/photo.tiff') ?? '', /photo\.tiff/);
  assert.equal(workspaceImageUrl('ses_1', 'notes.txt'), undefined);
  const imageId = 'a'.repeat(64);
  const html = renderToStaticMarkup(
    h(ToolMediaGallery, {
      media: [{ mediaId: imageId, mediaType: 'image/png', name: 'shot.png', bytes: 2048 }],
    }),
  );
  assert.ok(html.includes('2 KB'));
  assert.equal(html.includes('KiB'), false);
});

test('task block reuses the shared ticking clock instead of a local interval', () => {
  const source = readFileSync(new URL('../src/client/transcript/task-block.tsx', import.meta.url), 'utf8');
  assert.match(source, /import \{ useNow \} from '\.\.\/thread\/use-now\.ts'/);
  assert.ok(!source.includes('setInterval'), 'no duplicate timer loop remains');
});

test('named client surfaces route DOM reads through injected ports', () => {
  const read = (path: string): string =>
    readFileSync(new URL(`../src/client/${path}`, import.meta.url), 'utf8');
  const gallery = read('gallery/gallery-page.tsx');
  assert.ok(!/\bdocument\.(title|activeElement)\b/.test(gallery));
  assert.ok(gallery.includes('PageDomPort'));
  assert.ok(gallery.includes('dom.setDocumentTitle') && gallery.includes('dom.isActiveElement'));

  const catalog = read('settings/coordination-catalog-pane.tsx');
  assert.ok(!catalog.includes('requestAnimationFrame'));
  assert.ok(catalog.includes('scheduleFrame'));

  const dialog = read('settings/settings-dialog.tsx');
  assert.ok(!dialog.includes('document.'), 'settings dialog uses refs only');
  assert.ok(dialog.includes('bodyScrollRef') && dialog.includes('navButtonsRef'));

  const bootstrap = read('plugins/bootstrap.ts');
  assert.ok(!bootstrap.includes('document.'));
  assert.ok(bootstrap.includes('PluginDomPort'));
  assert.ok(bootstrap.includes('client.pluginBootstrap'));
  assert.ok(!bootstrap.includes('legacy'), 'legacy bootstrap fallback removed');
});

test('JSON size reasons derive from the configured caps', () => {
  const tooBig = tryFormatJson('x'.repeat(1_500_001));
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) assert.match(tooBig.reason, /1\.4 MB/);
});
