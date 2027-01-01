/**
 * Characterization tests for the single transcript viewport store:
 * visible-range prepends/resets, virtual height measurements and stale-update
 * safety, follow/unpin pin thresholds, and pending jump bookkeeping.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import { TranscriptViewportStore } from '../src/client/thread/transcript-viewport-store.ts';
import { USER_ROW_GAP_PX } from '../src/client/thread/virtual-transcript.ts';

const message = (id: string, text = id): Message =>
  ({
    id,
    sessionId: 'ses_example',
    seq: Number.parseInt(id.replace(/\D/g, ''), 10) || 0,
    at: 0,
    role: 'user',
    blocks: [{ type: 'text', text }],
  }) as Message;

const messages = (prefix: string, count: number): Message[] =>
  Array.from({ length: count }, (_, index) => message(`${prefix}${index}`));

test('visible window expands on prepends and resets with stale pending/reveal state on session switch', () => {
  const store = new TranscriptViewportStore({ initialVisibleCount: 10 });
  const initial = messages('m', 20);
  store.syncInput({ messages: initial, sessionId: 'ses_1', initialVisibleCount: 10 });
  assert.equal(store.getSnapshot().visibleLimit, 10);
  assert.equal(store.getSnapshot().hiddenCount, 10);

  const prepended = [message('p0'), message('p1'), message('p2'), ...initial];
  store.syncInput({ messages: prepended, sessionId: 'ses_1', initialVisibleCount: 10 });
  assert.equal(store.getSnapshot().visibleLimit, 13, 'older prepends stay visible');
  assert.equal(store.getSnapshot().hiddenCount, 10);

  store.setRevealRequest({ kind: 'older', rowId: 'm0' });
  store.setPendingFocusMessageId('m5');
  store.setPendingTaskJump({ taskId: 'task_old', messageId: 'm5', startedAt: 1 });
  store.updateVirtualFocus({ index: 4, nonce: 1 });
  store.syncInput({
    messages: [message('n0'), message('n1')],
    sessionId: 'ses_2',
    initialVisibleCount: 10,
  });
  const switched = store.getSnapshot();
  assert.equal(switched.visibleLimit, 10);
  assert.equal(switched.hiddenCount, 0);
  assert.equal(switched.revealRequest, null);
  assert.equal(switched.pendingFocusMessageId, null);
  assert.equal(switched.pendingTaskJump, null);
  assert.equal(switched.virtualFocus, null);

  // A stale pending-focus settlement from the previous session is rejected.
  store.setPendingFocusMessageId('n1');
  assert.equal(store.consumePendingFocus('m5'), false);
  assert.equal(store.getSnapshot().pendingFocusMessageId, 'n1');
  assert.equal(store.consumePendingFocus('n1'), true);
  assert.equal(store.getSnapshot().pendingFocusMessageId, null);
});

test('virtual measurements update effective heights and stale updates cannot leak across message sets', () => {
  const store = new TranscriptViewportStore({ initialVisibleCount: 60 });
  const initial = messages('m', 60);
  store.syncInput({ messages: initial, sessionId: 'ses_1', initialVisibleCount: 60 });
  const before = store.getSnapshot();
  assert.equal(before.isVirtual, true);
  assert.equal(before.effectiveHeights.length, 60);
  assert.ok(before.virtualWindow !== null);
  const estimated = before.effectiveHeights[50] as number;
  assert.ok(estimated > 0);
  assert.equal(store.recordMeasured('m50', 500), true);
  store.updateMeasuredVersion((value) => value + 1);
  assert.equal(store.getSnapshot().effectiveHeights[50], 500 + USER_ROW_GAP_PX);
  assert.notEqual(store.getSnapshot().effectiveHeights[50], estimated);

  // Rapid observer callbacks use a functional updater so neither bump is lost.
  const version = store.getMeasuredVersion();
  store.updateMeasuredVersion((value) => value + 1);
  store.updateMeasuredVersion((value) => value + 1);
  assert.equal(store.getMeasuredVersion(), version + 2);

  // Remove the measured row and apply a stale measurement for a vanished id:
  // current geometry is derived from the current message list only.
  const withoutMeasured = initial.filter((entry) => entry.id !== 'm50');
  store.syncInput({ messages: withoutMeasured, sessionId: 'ses_1', initialVisibleCount: 60 });
  const windowBefore = store.getSnapshot().virtualWindow;
  assert.equal(store.getSnapshot().effectiveHeights.length, 59);
  assert.equal(store.recordMeasured('stale-row', 9000), true);
  store.updateMeasuredVersion((value) => value + 1);
  const windowAfter = store.getSnapshot().virtualWindow;
  assert.deepEqual(windowAfter, windowBefore);
  assert.equal(store.getSnapshot().effectiveHeights.length, 59);
});

test('follow/unpin transitions honor pin distance and unpin clears both flags', () => {
  const store = new TranscriptViewportStore({ initialVisibleCount: 10 });
  store.syncInput({ messages: messages('m', 5), sessionId: 'ses_1', initialVisibleCount: 10 });
  assert.equal(store.getAutoFollow(), true);
  assert.equal(store.getPinned(), true);

  store.updatePinnedForDistance(200);
  assert.equal(store.getPinned(), false);
  store.setPinned(true);
  store.setAutoFollow(true);
  store.unpinForScroll();
  assert.equal(store.getAutoFollow(), false);
  assert.equal(store.getPinned(), false);

  store.setAutoFollow(true);
  assert.equal(store.updatePinnedForDistance(4), true);
  assert.equal(store.getPinned(), true);
  assert.equal(store.updatePinnedForDistance(4), false);
});

test('jump-to-message focus window centers the target and stale focus/task consumption is ignored', () => {
  const store = new TranscriptViewportStore({ initialVisibleCount: 60 });
  const initial = messages('m', 60);
  store.syncInput({ messages: initial, sessionId: 'ses_1', initialVisibleCount: 60 });
  store.updateVirtualFocus({ index: 55, nonce: 100 });
  const focused = store.getSnapshot().virtualWindow;
  assert.ok(focused !== null);
  assert.ok(focused.startIndex <= 55 && focused.endIndex > 55, 'focus target is mounted');
  assert.equal(store.getSnapshot().virtualFocus?.index, 55);

  // Superseding jump: stale pending ids cannot clear the newer target.
  store.setPendingFocusMessageId('m55');
  store.setPendingFocusMessageId('m10');
  assert.equal(store.consumePendingFocus('m55'), false);
  assert.equal(store.getSnapshot().pendingFocusMessageId, 'm10');

  store.setPendingTaskJump({ taskId: 'task_1', messageId: 'm10', startedAt: 1 });
  assert.equal(store.consumePendingTaskJump('task_other'), false);
  assert.equal(store.getSnapshot().pendingTaskJump?.taskId, 'task_1');
  assert.equal(store.consumePendingTaskJump('task_1'), true);
  assert.equal(store.getSnapshot().pendingTaskJump, null);

  store.setAutoFollow(false);
  store.updateVirtualFocus(null);
  store.updateVirtualScroll({ scrollTop: 0, viewportHeight: 600 });
  assert.equal(store.getSnapshot().virtualFocus, null);
  assert.equal(store.getSnapshot().virtualWindow?.startIndex, 0);
});
