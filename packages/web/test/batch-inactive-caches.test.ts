/**
 * Batch/inactive/cache guards for the thread perf slice:
 * - inactive cached threads are marked stale (never folded in the background)
 *   and `getCachedThread` then refuses them, which is exactly the predicate
 *   `useThread` uses to fall through to the snapshot-reload path;
 * - the retained native-history (`older`) window is page/message bounded;
 * - the incremental markdown lex cache is module-level (survives remount),
 *   the diff engine memoizes parse results in a bounded LRU, and code/diff
 *   surfaces cap synchronously rendered rows.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, StreamItem } from '@dirijen/web-sdk';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { EventHub } from '../src/client/hooks/event-hub.ts';
import {
  acquireCachedSession,
  getCachedThread,
  MAX_OLDER_MESSAGES,
  MAX_OLDER_PAGES,
  mergeOlderPage,
  setCachedThread,
} from '../src/client/hooks/use-thread.ts';
import { createJsDiffEngine, DIFF_RESULT_CACHE_MAX_ENTRIES } from '../src/client/lib/engines/diff.ts';
import { lexMarkdown } from '../src/client/lib/engines/markdown.ts';
import { createFolder } from '../src/client/thread/fold.ts';
import {
  CodeWriteView,
  DiffLinesView,
  MAX_RENDERED_CODE_LINES,
} from '../src/client/transcript/code-highlight.tsx';
import {
  incrementalLex,
  lexMarkdownIncremental,
  MARKDOWN_LEX_CACHE_MAX_ENTRIES,
  markdownLexCacheEntries,
} from '../src/client/transcript/markdown-cache.ts';

function fakeHub(): { hub: EventHub; emit(item: StreamItem): void } {
  const listeners = new Set<(item: StreamItem) => void>();
  const hub: EventHub = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    observeStatus: () => () => {},
    status: () => ({ connected: true, error: null, lastSeq: 0 }),
    recent: () => [],
    close: () => {},
  };
  return {
    hub,
    emit(item: StreamItem): void {
      for (const listener of listeners) listener(item);
    },
  };
}

function seedEntry(watermark: number) {
  const folder = createFolder([
    {
      id: 'msg_1',
      sessionId: 'ses_1',
      seq: 1,
      at: 100,
      role: 'assistant',
      turnId: 'turn_1',
      blocks: [{ type: 'text', text: 'seeded' }],
    },
  ]);
  return { folder, watermark, dirty: false, stale: false };
}

function textDelta(seq: number): StreamItem {
  return {
    stream: 'agent',
    seq,
    at: 100 + seq,
    sessionId: 'ses_1',
    adapterId: 'demo',
    parentSessionId: null,
    turnId: 'turn_1',
    event: { type: 'text.delta', text: ' live' },
  };
}

test('inactive cached thread is marked stale instead of folded, and the reload predicate fires', () => {
  const { hub, emit } = fakeHub();
  const entry = seedEntry(10);
  setCachedThread(hub, 'ses_1', entry);

  emit(textDelta(11));

  assert.equal(entry.stale, true, 'hub marks the inactive entry stale');
  assert.equal(entry.watermark, 10, 'watermark is not advanced by skipped folding');
  assert.deepEqual(
    entry.folder.messages()[0]?.blocks,
    [{ type: 'text', text: 'seeded' }],
    'inactive folder is not eagerly applied',
  );
  // Recovery proof: `useThread`'s effect treats `undefined` here as
  // "no usable cache" and takes the snapshot `load()` path, which replays
  // everything after the snapshot watermark — no deltas are lost.
  assert.equal(getCachedThread(hub, 'ses_1'), undefined, 'stale entry is refused on next activation');
});

test('hub items at or below the watermark do not stale an inactive entry', () => {
  const { hub, emit } = fakeHub();
  const entry = seedEntry(10);
  setCachedThread(hub, 'ses_1', entry);

  emit(textDelta(10));
  emit(textDelta(3));

  assert.equal(entry.stale, false, 'already-folded seqs are not missed deltas');
  assert.equal(getCachedThread(hub, 'ses_1'), entry, 'entry stays reusable');
});

test('active cached thread is left alone by the hub (the hook folds it)', () => {
  const { hub, emit } = fakeHub();
  const entry = seedEntry(10);
  setCachedThread(hub, 'ses_1', entry);
  const release = acquireCachedSession(hub, 'ses_1');

  emit(textDelta(11));

  assert.equal(entry.stale, false, 'active entries are never stale-marked');
  assert.deepEqual(
    entry.folder.messages()[0]?.blocks,
    [{ type: 'text', text: 'seeded' }],
    'hub does not fold active entries either',
  );
  release();
});

test('stream.lagged dirties every cached entry so the next activation reloads', () => {
  const { hub, emit } = fakeHub();
  const entry = seedEntry(10);
  setCachedThread(hub, 'ses_1', entry);

  emit({
    stream: 'runtime',
    seq: 99,
    at: 999,
    sessionId: 'ses_1',
    event: { type: 'stream.lagged', fromSeq: 11, toSeq: 99, missed: 88 },
  });

  assert.equal(entry.dirty, true);
  assert.equal(getCachedThread(hub, 'ses_1'), undefined, 'dirty entry refused -> snapshot reload');
});

const olderMsg = (id: string): Message => ({
  id,
  sessionId: 'ses_1',
  seq: 0,
  at: 0,
  role: 'assistant',
  blocks: [{ type: 'text', text: id }],
});

test('mergeOlderPage keeps a long history reachable back to its initial prompt', () => {
  // Six Pi-sized pages (40 messages each) must all survive so the oldest
  // page (which carries the initial prompt) stays mounted and reachable.
  let messages: Message[] = [];
  let pageSizes: number[] = [];
  for (let page = 1; page <= 6; page += 1) {
    const pageMessages = Array.from({ length: 40 }, (_, i) => olderMsg(`p${page}-${i}`));
    const merged = mergeOlderPage(messages, pageMessages, page === 1, pageSizes);
    messages = merged.messages;
    pageSizes = merged.pageSizes;
  }
  assert.equal(pageSizes.length, 6);
  assert.equal(messages.length, 240);
  assert.equal(messages[0]?.id, 'p6-0', 'the oldest fetched page survives');
  assert.equal(messages.at(-1)?.id, 'p1-39', 'the newest fetched page stays at the tail');
});

test('mergeOlderPage bounds the retained window by pages and by messages', () => {
  // Page cap: one page past the bound drops only the oldest fetched page.
  let messages: Message[] = [];
  let pageSizes: number[] = [];
  for (let page = 1; page <= MAX_OLDER_PAGES + 1; page += 1) {
    const pageMessages = Array.from({ length: 10 }, (_, i) => olderMsg(`p${page}-${i}`));
    const merged = mergeOlderPage(messages, pageMessages, page === 1, pageSizes);
    messages = merged.messages;
    pageSizes = merged.pageSizes;
  }
  assert.equal(pageSizes.length, MAX_OLDER_PAGES);
  assert.equal(messages.length, MAX_OLDER_PAGES * 10, 'oldest page truncated at the page cap');
  assert.equal(messages[0]?.id, `p${MAX_OLDER_PAGES}-0`, 'window starts at the oldest retained page');
  assert.equal(messages.at(-1)?.id, 'p1-9', 'newest page is retained at the tail');

  // Message cap: a 1000-message older page on top of 1500 newer messages
  // drops the oldest 500 messages from the top of the fetched older page.
  const newerCount = 1_500;
  const olderCount = 1_000;
  const big = mergeOlderPage(
    Array.from({ length: newerCount }, (_, i) => olderMsg(`newer-${i}`)),
    Array.from({ length: olderCount }, (_, i) => olderMsg(`older-${i}`)),
    false,
    [newerCount],
  );
  assert.equal(big.messages.length, MAX_OLDER_MESSAGES);
  assert.equal(
    big.messages[0]?.id,
    `older-${olderCount - (newerCount + olderCount - MAX_OLDER_MESSAGES)}`,
    'oldest messages truncated first',
  );
  assert.equal(
    big.messages.at(-1)?.id,
    `newer-${newerCount - 1}`,
    'newest retained messages stay at the tail',
  );

  // Reset discards the previous session's window entirely.
  const reset = mergeOlderPage(messages, [olderMsg('fresh-0')], true, pageSizes);
  assert.deepEqual(
    reset.messages.map((m) => m.id),
    ['fresh-0'],
  );
  assert.deepEqual(reset.pageSizes, [1]);
});

test('incrementalLex matches a full lex when the grown tail has no link reference definitions', () => {
  const base =
    '# Batchcache title\n\nFirst paragraph has enough words here.\n\nSecond paragraph follows.\n\nThird tail paragraph ends.';
  const grown = `${base} Continued.`;
  const prevTokens = lexMarkdown(base);
  const incremental = incrementalLex({ text: base, tokens: prevTokens }, grown);

  assert.equal(
    incremental.map((t) => t.raw).join(''),
    lexMarkdown(grown)
      .map((t) => t.raw)
      .join(''),
    'incremental lex covers exactly the grown text',
  );

  // A link-reference definition in the tail must force the full-lex fallback.
  const withRef = `${base}\n\n[batchcache-ref]: https://example.com/docs`;
  assert.deepEqual(
    incrementalLex({ text: base, tokens: prevTokens }, withRef),
    lexMarkdown(withRef),
    'ref-def tail falls back to a full lex',
  );
});

test('module-level markdown lex cache survives remount and stays bounded', () => {
  const base =
    '# Remount heading\n\nAlpha paragraph with several words.\n\nBeta paragraph also here.\n\nGamma tail.';
  const first = lexMarkdownIncremental(base);
  // A remounted component has no local state; the shared cache must hit.
  const remounted = lexMarkdownIncremental(base);
  assert.equal(remounted, first, 'exact-text cache hit returns the retained token array');

  const grownText = `${base} Extended.`;
  const grown = lexMarkdownIncremental(grownText);
  assert.notEqual(grown, first);
  const grownAgain = lexMarkdownIncremental(grownText);
  assert.equal(grownAgain, grown, 'streamed extension is retained for the next mount');

  for (let i = 0; i < MARKDOWN_LEX_CACHE_MAX_ENTRIES + 16; i += 1) {
    lexMarkdownIncremental(`# Bound marker ${i}\n\nUnique paragraph ${i} with words.`);
  }
  assert.ok(markdownLexCacheEntries() <= MARKDOWN_LEX_CACHE_MAX_ENTRIES, 'cache never exceeds its entry cap');
});

test('diff engine memoizes parse results in a bounded LRU', () => {
  const engine = createJsDiffEngine();
  const patch = (name: string) =>
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,1 +1,1 @@\n-old\n+new ${name}\n`;

  const first = engine.parseGitPatches(patch('a.ts'));
  assert.equal(engine.parseGitPatches(patch('a.ts')), first, 'identical patch text hits the cache');

  const diffA = engine.computeLineDiff('one\ntwo', 'one\nTWO');
  assert.equal(engine.computeLineDiff('one\ntwo', 'one\nTWO'), diffA, 'identical line diff hits the cache');
  assert.notEqual(
    engine.computeLineDiff('one\ntwo', 'one\nTWO', 5),
    diffA,
    'startLine participates in the cache key',
  );

  const unified = patch('b.ts');
  assert.equal(
    engine.parseUnifiedDiff(unified),
    engine.parseUnifiedDiff(unified),
    'unified parse is memoized',
  );

  for (let i = 0; i < DIFF_RESULT_CACHE_MAX_ENTRIES + 1; i += 1) {
    engine.parseGitPatches(patch(`f${i}.ts`));
  }
  const reparsed = engine.parseGitPatches(patch('a.ts'));
  assert.notEqual(reparsed, first, 'oldest entry was evicted past the cap');
  assert.deepEqual(reparsed, first, 'evicted result recomputes identically');
});

test('code and diff surfaces render at most MAX_RENDERED_CODE_LINES rows plus a summary', () => {
  const total = MAX_RENDERED_CODE_LINES + 25;
  const content = Array.from({ length: total }, (_, i) => `line-marker-${i}`).join('\n');
  const codeHtml = renderToStaticMarkup(createElement(CodeWriteView, { content, language: 'text' }));
  assert.ok(codeHtml.includes(`…25 more lines`), 'hidden code lines are summarized');
  assert.ok(codeHtml.includes('line-marker-1499'), 'last in-cap line renders');
  assert.ok(!codeHtml.includes('line-marker-1500'), 'lines past the cap do not render');

  const diffLines = Array.from({ length: total }, (_, i) => ({
    kind: 'context' as const,
    text: `diff-marker-${i}`,
    oldLine: i + 1,
    newLine: i + 1,
  }));
  const diffHtml = renderToStaticMarkup(createElement(DiffLinesView, { lines: diffLines, language: 'text' }));
  assert.ok(diffHtml.includes(`…25 more lines`), 'hidden diff lines are summarized');
  assert.ok(!diffHtml.includes('diff-marker-1524'), 'diff lines past the cap do not render');
});
