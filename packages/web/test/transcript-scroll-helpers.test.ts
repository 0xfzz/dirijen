/**
 * Unit contracts for the pure transcript scroll/anchor/history seams used by
 * the hooks and imported directly by the formal models.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import {
  assembleSnapshotMessages,
  MAX_OLDER_MESSAGES,
  MAX_OLDER_PAGES,
  mergeOlderPage,
  selectTruncatedPrefix,
} from '../src/client/thread/history-window.ts';
import {
  captureAnchorFromModel,
  captureScrollAnchor,
  findViewportRow,
  focusSettleScrollTop,
  planAnchorRestore,
  prependedCount,
  revealAnchorSnapshot,
  revealRowViewOffset,
  shouldSuppressAnchor,
} from '../src/client/thread/transcript-anchor.ts';
import {
  autoFollowForDistance,
  autoFollowOnScroll,
  detectUserScrollUpDecision,
  JUMP_MAX_ATTEMPTS,
  jumpSettleStep,
  layoutGrowthSnapDecision,
  layoutSettlingScrollDecision,
  pinnedForDistance,
  SCROLL_OLDER_TOP_PX,
  shouldLoadOlderAtScroll,
  shouldShowEarlierAtScroll,
  touchMoveDecision,
  wheelScrollDecision,
} from '../src/client/thread/transcript-scroll-policy.ts';
import {
  AUTO_FOLLOW_THRESHOLD,
  PIN_THRESHOLD,
  VISIBLE_WINDOW_STEP,
} from '../src/client/thread/transcript-view-types.ts';

const message = (id: string, seq: number, text = id): Message =>
  ({
    id,
    sessionId: 'ses_example',
    seq,
    at: seq,
    role: 'user',
    blocks: [{ type: 'text', text }],
  }) as Message;

test('scroll policy constants preserve production thresholds', () => {
  assert.equal(AUTO_FOLLOW_THRESHOLD, 8);
  assert.equal(PIN_THRESHOLD, 72);
  assert.equal(VISIBLE_WINDOW_STEP, 60);
  assert.equal(SCROLL_OLDER_TOP_PX, 140);
  assert.equal(JUMP_MAX_ATTEMPTS, 12);
  assert.equal(MAX_OLDER_PAGES, 50);
  assert.equal(MAX_OLDER_MESSAGES, 2_000);
  // Six full pages of 40 messages must remain reachable under production caps.
  assert.ok(MAX_OLDER_PAGES >= 6);
  assert.ok(MAX_OLDER_MESSAGES >= 6 * 40);
});

test('wheel and touch gestures unpin and request older pages only at the top', () => {
  assert.deepEqual(wheelScrollDecision({ deltaY: -10, scrollTop: 0, hasOlder: true, loadingOlder: false }), {
    unpins: true,
    requestsOlder: true,
  });
  assert.deepEqual(wheelScrollDecision({ deltaY: -0.5, scrollTop: 0, hasOlder: true, loadingOlder: false }), {
    unpins: false,
    requestsOlder: false,
  });
  assert.deepEqual(wheelScrollDecision({ deltaY: 10, scrollTop: 0, hasOlder: true, loadingOlder: false }), {
    unpins: false,
    requestsOlder: false,
  });
  assert.deepEqual(wheelScrollDecision({ deltaY: -10, scrollTop: 3, hasOlder: true, loadingOlder: false }), {
    unpins: true,
    requestsOlder: false,
  });
  assert.deepEqual(wheelScrollDecision({ deltaY: -10, scrollTop: 0, hasOlder: true, loadingOlder: true }), {
    unpins: true,
    requestsOlder: false,
  });
  assert.deepEqual(wheelScrollDecision({ deltaY: -10, scrollTop: 0, hasOlder: false, loadingOlder: false }), {
    unpins: true,
    requestsOlder: false,
  });

  assert.deepEqual(
    touchMoveDecision({ deltaFromStart: 5, scrollTop: 0, hasOlder: true, loadingOlder: false }),
    { unpins: true, requestsOlder: false },
  );
  assert.deepEqual(
    touchMoveDecision({ deltaFromStart: 25, scrollTop: 0, hasOlder: true, loadingOlder: false }),
    { unpins: true, requestsOlder: true },
  );
  assert.deepEqual(
    touchMoveDecision({ deltaFromStart: 25, scrollTop: 0, hasOlder: true, loadingOlder: true }),
    { unpins: true, requestsOlder: false },
  );
  assert.deepEqual(
    touchMoveDecision({ deltaFromStart: 4, scrollTop: 0, hasOlder: true, loadingOlder: false }),
    { unpins: false, requestsOlder: false },
  );
});

test('pending upward movement is detected before streaming growth can snap', () => {
  assert.equal(
    detectUserScrollUpDecision({
      autoFollow: true,
      scrollTop: 95,
      metricsScrollTop: 100,
      scrollHeight: 1_000,
      clientHeight: 300,
    }),
    true,
  );
  assert.equal(
    detectUserScrollUpDecision({
      autoFollow: false,
      scrollTop: 95,
      metricsScrollTop: 100,
      scrollHeight: 1_000,
      clientHeight: 300,
    }),
    false,
  );
  assert.equal(
    detectUserScrollUpDecision({
      autoFollow: true,
      scrollTop: 100,
      metricsScrollTop: 100,
      scrollHeight: 1_000,
      clientHeight: 300,
    }),
    false,
  );
  assert.equal(
    detectUserScrollUpDecision({
      autoFollow: true,
      scrollTop: 700,
      metricsScrollTop: 800,
      scrollHeight: 1_000,
      clientHeight: 300,
    }),
    false,
    'already at the bottom edge',
  );
});

test('layout settle/growth snap decisions stay gated by auto-follow', () => {
  assert.deepEqual(
    layoutSettlingScrollDecision({
      layoutSettling: true,
      autoFollow: true,
      scrollTop: 100,
      prevScrollTop: 100,
      distance: 3,
    }),
    { handled: true, snap: true },
  );
  assert.deepEqual(
    layoutSettlingScrollDecision({
      layoutSettling: true,
      autoFollow: true,
      scrollTop: 90,
      prevScrollTop: 100,
      distance: 20,
    }),
    { handled: false, snap: false },
  );
  assert.deepEqual(
    layoutSettlingScrollDecision({
      layoutSettling: true,
      autoFollow: false,
      scrollTop: 100,
      prevScrollTop: 100,
      distance: 20,
    }),
    { handled: false, snap: false },
  );

  const grown = {
    autoFollow: true,
    scrollTop: 100,
    prevScrollTop: 100,
    distance: 20,
    clientHeight: 300,
    prevClientHeight: 300,
    scrollHeight: 500,
    prevScrollHeight: 400,
    prevBoxClientHeight: 300,
    prevBoxScrollHeight: 400,
  };
  assert.equal(layoutGrowthSnapDecision(grown), true);
  assert.equal(layoutGrowthSnapDecision({ ...grown, autoFollow: false }), false);
  assert.equal(layoutGrowthSnapDecision({ ...grown, scrollTop: 50 }), false);
  assert.equal(layoutGrowthSnapDecision({ ...grown, distance: 8 }), false);
  assert.equal(
    layoutGrowthSnapDecision({ ...grown, scrollHeight: 400, prevBoxScrollHeight: 450 }),
    false,
    'unchanged metrics are not a growth trigger',
  );
  assert.equal(
    layoutGrowthSnapDecision({ ...grown, clientHeight: 250, prevClientHeight: 300 }),
    true,
    'viewport shrink is also a layout growth trigger',
  );
});

test('any real upward movement unpins, even inside the auto-follow band', () => {
  const smallUp = autoFollowOnScroll({
    autoFollow: true,
    scrollTop: 96,
    prevScrollTop: 100,
    distance: 5,
  });
  assert.deepEqual(smallUp, { autoFollow: false, cancelLayoutSettle: true });

  const atBottom = autoFollowOnScroll({
    autoFollow: false,
    scrollTop: 100,
    prevScrollTop: 100,
    distance: 5,
  });
  assert.deepEqual(atBottom, { autoFollow: true, cancelLayoutSettle: false });

  const mid = autoFollowOnScroll({
    autoFollow: false,
    scrollTop: 100,
    prevScrollTop: 100,
    distance: 200,
  });
  assert.deepEqual(mid, { autoFollow: false, cancelLayoutSettle: false });
  assert.equal(pinnedForDistance(72), true);
  assert.equal(pinnedForDistance(73), false);
  assert.equal(autoFollowForDistance(8), true);
  assert.equal(autoFollowForDistance(9), false);
});

test('near-top older-page and show-earlier triggers', () => {
  assert.equal(
    shouldLoadOlderAtScroll({
      hasOlder: true,
      loadingOlder: false,
      scrollTop: 140,
      isVirtual: false,
      hiddenCount: 0,
    }),
    true,
  );
  assert.equal(
    shouldLoadOlderAtScroll({
      hasOlder: true,
      loadingOlder: false,
      scrollTop: 140,
      isVirtual: false,
      hiddenCount: 5,
    }),
    false,
    'non-virtual waits for hidden local rows to expand first',
  );
  assert.equal(
    shouldLoadOlderAtScroll({
      hasOlder: true,
      loadingOlder: false,
      scrollTop: 140,
      isVirtual: true,
      hiddenCount: 5,
    }),
    true,
  );
  assert.equal(
    shouldLoadOlderAtScroll({
      hasOlder: true,
      loadingOlder: true,
      scrollTop: 0,
      isVirtual: true,
      hiddenCount: 0,
    }),
    false,
  );
  assert.equal(shouldShowEarlierAtScroll({ isVirtual: false, scrollTop: 139, hiddenCount: 1 }), true);
  assert.equal(shouldShowEarlierAtScroll({ isVirtual: true, scrollTop: 139, hiddenCount: 1 }), false);
});

test('jump settlement is bounded and stops after settled frames or attempts', () => {
  assert.deepEqual(jumpSettleStep({ distance: 10, settledFrames: 0, attempts: 0 }), {
    snap: true,
    settledFrames: 0,
    attempts: 1,
    done: false,
  });
  assert.deepEqual(jumpSettleStep({ distance: 1, settledFrames: 0, attempts: 3 }), {
    snap: false,
    settledFrames: 1,
    attempts: 4,
    done: false,
  });
  assert.deepEqual(jumpSettleStep({ distance: 1, settledFrames: 1, attempts: 4 }), {
    snap: false,
    settledFrames: 2,
    attempts: 5,
    done: true,
  });
  assert.deepEqual(jumpSettleStep({ distance: 10, settledFrames: 1, attempts: 11 }), {
    snap: true,
    settledFrames: 0,
    attempts: 12,
    done: true,
  });
});

test('history window caps are injectable and preserve truncation rules', () => {
  const p1 = [message('a', 1), message('b', 2)];
  const p2 = [message('c', 3), message('d', 4)];
  const p3 = [message('e', 5)];
  let current: Message[] = [];
  let sizes: number[] = [];
  const limits = { maxPages: 2, maxMessages: 3 };
  let merged = mergeOlderPage(current, p1, true, sizes, limits);
  assert.deepEqual(merged.pageSizes, [2]);
  current = merged.messages;
  sizes = merged.pageSizes;
  merged = mergeOlderPage(current, p2, false, sizes, limits);
  assert.deepEqual(
    merged.messages.map((m) => m.id),
    ['d', 'a', 'b'],
  );
  assert.deepEqual(merged.pageSizes, [2, 1]);
  current = merged.messages;
  sizes = merged.pageSizes;
  merged = mergeOlderPage(current, p3, false, sizes, limits);
  assert.deepEqual(
    merged.messages.map((m) => m.id),
    ['d', 'a', 'b'],
  );
  assert.deepEqual(merged.pageSizes, [2, 1]);
  const reset = mergeOlderPage(current, p3, true, sizes, limits);
  assert.deepEqual(
    reset.messages.map((m) => m.id),
    ['e'],
  );
  assert.deepEqual(reset.pageSizes, [1]);
});

test('mergeOlderPage is idempotent for overlapping/retried pages and drops in-page duplicates', () => {
  const first = mergeOlderPage([], [message('b', 2), message('a', 1), message('b', 2)], true, []);
  assert.deepEqual(
    first.messages.map((m) => m.id),
    ['b', 'a'],
    'duplicate ids inside one page are kept once',
  );
  assert.deepEqual(first.pageSizes, [2]);

  const next = mergeOlderPage(
    first.messages,
    [message('c', 3), message('b', 2), message('d', 4), message('c', 3)],
    false,
    first.pageSizes,
  );
  assert.deepEqual(
    next.messages.map((m) => m.id),
    ['c', 'd', 'b', 'a'],
    'messages already retained are not prepended again',
  );
  assert.deepEqual(next.pageSizes, [2, 2]);

  // Retrying the exact same page must not duplicate messages or consume a page slot.
  const retry = mergeOlderPage(next.messages, [message('c', 3), message('d', 4)], false, next.pageSizes);
  assert.deepEqual(
    retry.messages.map((m) => m.id),
    ['c', 'd', 'b', 'a'],
  );
  assert.deepEqual(retry.pageSizes, [2, 2]);
});

test('truncated snapshot keeps only older non-local prefix messages', () => {
  const previous = [
    message('local_1', 99),
    message('msg_0', 0),
    message('msg_2', 2),
    message('msg_5', 5),
    message('msg_10', 10),
  ];
  const base = [message('msg_10', 10), message('msg_11', 11)];
  assert.deepEqual(
    selectTruncatedPrefix(previous, base).map((m) => m.id),
    ['msg_2', 'msg_5'],
  );
  const assembled = assembleSnapshotMessages(previous, base, true);
  assert.deepEqual(
    assembled.messages.map((m) => m.id),
    ['msg_2', 'msg_5', 'msg_10', 'msg_11'],
  );
  assert.deepEqual(
    assembled.prefix.map((m) => m.id),
    ['msg_2', 'msg_5'],
  );
  const complete = assembleSnapshotMessages(previous, base, false);
  assert.deepEqual(
    complete.messages.map((m) => m.id),
    ['msg_10', 'msg_11'],
  );
  assert.deepEqual(complete.prefix, []);
  const emptyBase = assembleSnapshotMessages(previous, [], true);
  assert.deepEqual(
    emptyBase.messages.map((m) => m.id),
    ['msg_2', 'msg_5', 'msg_10'],
  );
});

test('anchor capture selects the viewport row or model fallback', () => {
  const messages = [message('m1', 1), message('m2', 2), message('m3', 3)];
  const heights = [100, 100, 100];
  const rows = [
    { id: 'm1', top: -80, bottom: 20 },
    { id: 'm2', top: 20, bottom: 120 },
  ];
  assert.equal(findViewportRow(rows, 0, 100)?.id, 'm1');
  assert.deepEqual(
    captureScrollAnchor({
      rows,
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      scrollerBottom: 100,
      bodyTop: 0,
    }),
    { id: 'm1', viewOffset: -80, modelOffset: 0 },
  );
  const nonVirtual = captureScrollAnchor({
    rows: [{ id: 'm2', top: 20, bottom: 120 }],
    messages,
    effectiveHeights: [],
    scrollerTop: 0,
    scrollerBottom: 100,
    bodyTop: null,
  });
  assert.deepEqual(nonVirtual, { id: 'm2', viewOffset: 20 });
  const fallback = captureScrollAnchor({
    rows: [],
    messages,
    effectiveHeights: heights,
    scrollerTop: 0,
    scrollerBottom: 100,
    bodyTop: 150,
  });
  assert.deepEqual(fallback, { id: 'm2', viewOffset: -50, modelOffset: 50 });
  assert.deepEqual(captureAnchorFromModel({ messages, effectiveHeights: heights, bodyTop: 250 }), {
    id: 'm3',
    viewOffset: -50,
    modelOffset: 50,
  });
});

test('anchor suppression, prepend count, restore plan and focus centering', () => {
  const messages = [message('m1', 1), message('m2', 2)];
  const heights = [100, 100];
  const baseFlags = {
    autoFollow: false,
    jumping: false,
    pendingExpandHeight: false,
    pendingFocusMessageId: false,
    pendingTaskJump: false,
    virtualFocus: false,
    suppressAnchor: false,
    isVirtual: true,
    wasVirtual: true,
  };
  assert.equal(shouldSuppressAnchor(baseFlags), false);
  assert.equal(shouldSuppressAnchor({ ...baseFlags, autoFollow: true }), true);
  assert.equal(shouldSuppressAnchor({ ...baseFlags, isVirtual: true, wasVirtual: false }), true);
  assert.equal(prependedCount(messages, 'm2'), 1);
  assert.equal(prependedCount(messages, 'm1'), 0);
  assert.equal(prependedCount(messages, null), -1);
  assert.equal(prependedCount(messages, 'missing'), -1);

  // A prepended older page never jumps to the top: the old reading row's
  // viewport offset is restored by shifting scrollTop to absorb the insert.
  assert.deepEqual(
    planAnchorRestore({
      anchor: { id: 'm1', viewOffset: 0, modelOffset: 0 },
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      rowTop: 20,
      bodyTop: 0,
      isVirtual: true,
      prepended: 1,
    }),
    { kind: 'row', delta: 20, sync: true, after: 'sync' },
  );
  assert.deepEqual(
    planAnchorRestore({
      anchor: { id: 'm1', viewOffset: 10, modelOffset: 0 },
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      rowTop: 30,
      bodyTop: 0,
      isVirtual: true,
      prepended: 0,
    }),
    { kind: 'row', delta: 20, sync: true, after: 'sync' },
  );
  assert.deepEqual(
    planAnchorRestore({
      anchor: { id: 'm1', viewOffset: 10 },
      messages,
      effectiveHeights: [],
      scrollerTop: 0,
      rowTop: 30,
      bodyTop: null,
      isVirtual: false,
      prepended: 0,
    }),
    { kind: 'row', delta: 20, sync: false, after: 'capture' },
  );
  assert.deepEqual(
    planAnchorRestore({
      anchor: { id: 'm2', viewOffset: 0, modelOffset: -100 },
      messages,
      effectiveHeights: heights,
      scrollerTop: 37,
      rowTop: null,
      bodyTop: 5,
      isVirtual: true,
      prepended: 0,
    }),
    { kind: 'model', delta: -5 },
  );
  assert.deepEqual(
    planAnchorRestore({
      anchor: { id: 'm2', viewOffset: 0, modelOffset: -100 },
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      rowTop: null,
      bodyTop: 0,
      isVirtual: true,
      prepended: 0,
    }),
    { kind: 'sync' },
  );
  assert.deepEqual(
    planAnchorRestore({
      anchor: { id: 'missing', viewOffset: 0 },
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      rowTop: null,
      bodyTop: 0,
      isVirtual: true,
      prepended: 0,
    }),
    { kind: 'capture' },
  );
  assert.equal(focusSettleScrollTop(heights, 1, 100), 50);
  assert.equal(focusSettleScrollTop(heights, 0, 100), 0);
});

test('explicit reveal helpers place the boundary row below the top edge and lock model offset', () => {
  assert.equal(revealRowViewOffset(0), 24);
  assert.equal(revealRowViewOffset(686), 240);
  assert.equal(revealRowViewOffset(48), 24, 'tiny viewports stay clamped to the minimum top inset');
  assert.deepEqual(revealAnchorSnapshot('m1', 240, true), {
    id: 'm1',
    viewOffset: 240,
    modelOffset: -240,
  });
  assert.deepEqual(revealAnchorSnapshot('m1', 240, false), { id: 'm1', viewOffset: 240 });
});
