/**
 * Pure transcript windowing (roadmap 1.4.1): offsets, clamping, overscan,
 * focus/start-floor widening, and the measured-height adapter. No DOM.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message } from '@dirijen/web-sdk';
import {
  computeWindow,
  computeWindowWithOffsets,
  createVirtualTranscriptAdapter,
  createWindowComputer,
  estimateMessageHeight,
  indexAtOffset,
  offsetForIndex,
  prefixOffsets,
  ROW_GAP_PX,
  VIRTUAL_TRANSCRIPT_THRESHOLD,
} from '../src/client/thread/virtual-transcript.ts';

const uniform = (count: number, height: number): number[] => new Array<number>(count).fill(height);

function message(id: string, text: string, role: Message['role'] = 'assistant'): Message {
  return {
    id,
    sessionId: 'ses_example',
    seq: 0,
    at: 0,
    role,
    blocks: [{ type: 'text', text }],
  } as Message;
}

test('empty list windows to nothing', () => {
  assert.deepEqual(computeWindow({ count: 0, heights: [], scrollTop: 0, viewportHeight: 600 }), {
    startIndex: 0,
    endIndex: 0,
    topSpacerPx: 0,
    bottomSpacerPx: 0,
    totalHeightPx: 0,
  });
});

test('window at the top mounts viewport + overscan and preserves total geometry', () => {
  // 100 rows x 100px, 300px viewport at scrollTop 0: visible rows 0..2 (0,100,200 tops),
  // +2 overscan below -> end 5 (exclusive), spacer below = 95 rows.
  const win = computeWindow({
    count: 100,
    heights: uniform(100, 100),
    scrollTop: 0,
    viewportHeight: 300,
    overscan: 2,
  });
  assert.equal(win.startIndex, 0);
  assert.equal(win.endIndex, 5);
  assert.equal(win.topSpacerPx, 0);
  assert.equal(win.bottomSpacerPx, 9500);
  assert.equal(win.totalHeightPx, 10000);
});

test('mid-scroll window is centred on the first visible row', () => {
  const win = computeWindow({
    count: 100,
    heights: uniform(100, 100),
    scrollTop: 500,
    viewportHeight: 200,
    overscan: 8,
  });
  // First visible = row 5 (top 500); last visible row 6 (top 600 < 700).
  assert.equal(win.startIndex, 0, 'overscan clamps at the top');
  assert.equal(win.endIndex, 15);
  assert.equal(win.topSpacerPx, 0);
  assert.equal(win.bottomSpacerPx, 8500);
});

test('scrollTop/Infinity clamp to the tail (bottom-pin anchor)', () => {
  const win = computeWindow({
    count: 100,
    heights: uniform(100, 100),
    scrollTop: Number.POSITIVE_INFINITY,
    viewportHeight: 300,
    overscan: 8,
  });
  assert.equal(win.endIndex, 100);
  assert.equal(win.bottomSpacerPx, 0);
  assert.ok(win.startIndex <= 97, `tail window starts near the end, got ${win.startIndex}`);
  assert.equal(win.topSpacerPx + (win.endIndex - win.startIndex) * 100, win.totalHeightPx);
});

test('negative / overshooting scrollTop and non-positive viewport clamp safely', () => {
  const neg = computeWindow({
    count: 10,
    heights: uniform(10, 100),
    scrollTop: -500,
    viewportHeight: 200,
    overscan: 1,
  });
  assert.equal(neg.startIndex, 0);
  const beyond = computeWindow({
    count: 10,
    heights: uniform(10, 100),
    scrollTop: 999_999,
    viewportHeight: 200,
    overscan: 1,
  });
  assert.equal(beyond.endIndex, 10);
  assert.equal(beyond.bottomSpacerPx, 0);
  const noViewport = computeWindow({
    count: 10,
    heights: uniform(10, 100),
    scrollTop: 0,
    viewportHeight: 0,
    overscan: 0,
  });
  assert.ok(noViewport.endIndex > noViewport.startIndex, 'fallback viewport still mounts rows');
});

test('variable heights: offsets and first-visible use real spans', () => {
  const heights = [50, 150, 50, 200, 50];
  assert.equal(offsetForIndex(heights, 0), 0);
  assert.equal(offsetForIndex(heights, 2), 200);
  assert.equal(offsetForIndex(heights, 5), 500);
  assert.equal(indexAtOffset(heights, 0), 0);
  assert.equal(indexAtOffset(heights, 49), 0);
  assert.equal(indexAtOffset(heights, 50), 1, 'boundary belongs to the next row');
  assert.equal(indexAtOffset(heights, 199), 1);
  assert.equal(indexAtOffset(heights, 200), 2);
  assert.equal(indexAtOffset(heights, 10_000), 4, 'beyond the end clamps to the last row');

  // Offsets are 0,50,200,250,450,500: scrollTop 210 sits in row 2 (200..250);
  // viewport bottom 310 reaches row 3. Overscan 1 -> rows 1..5.
  const win = computeWindow({ count: 5, heights, scrollTop: 210, viewportHeight: 100, overscan: 1 });
  assert.equal(win.startIndex, 1);
  assert.equal(win.endIndex, 5);
  assert.equal(win.topSpacerPx, 50);
  assert.equal(win.bottomSpacerPx, 0);
  // Spacer accounting is exact: top + mounted + bottom == total.
  const mounted = heights.slice(win.startIndex, win.endIndex).reduce((a, b) => a + b, 0);
  assert.equal(win.topSpacerPx + mounted + win.bottomSpacerPx, win.totalHeightPx);
});

test('focusIndex widens the window to include the target (scroll-to-message)', () => {
  const win = computeWindow({
    count: 100,
    heights: uniform(100, 100),
    scrollTop: 0,
    viewportHeight: 300,
    overscan: 8,
    focusIndex: 40,
  });
  assert.ok(win.startIndex <= 40 && 40 < win.endIndex, 'focus row is mounted');
  assert.equal(win.startIndex, 32, 'focus neighbourhood starts overscan above the target');
  assert.ok(win.endIndex >= 49, 'and overscan below it');
});

test('startFloor mounts rows above the scroll-derived window (show earlier)', () => {
  const win = computeWindow({
    count: 100,
    heights: uniform(100, 100),
    scrollTop: 5000,
    viewportHeight: 300,
    overscan: 8,
    startFloor: 0,
  });
  assert.equal(win.startIndex, 0, 'floor pulls the window start to the floor');
  assert.ok(win.endIndex > 50, 'scroll-derived tail of the range is kept');
});

test('adapter: measured height wins, estimate is the fallback, gap is added once', () => {
  const measured = new Map<string, number>();
  const adapter = createVirtualTranscriptAdapter(measured);
  const m = message('m1', 'hello');

  assert.equal(adapter.heightFor(m), estimateMessageHeight(m) + ROW_GAP_PX);

  assert.equal(adapter.recordMeasured('m1', 200), true);
  assert.equal(adapter.heightFor(m), 200 + ROW_GAP_PX);
  assert.equal(adapter.measuredHeight('m1'), 200);

  assert.equal(adapter.recordMeasured('m1', 201), false, 'sub-threshold jitter is ignored');
  assert.equal(adapter.recordMeasured('m1', 260), true);
  assert.equal(adapter.recordMeasured('m1', -5), false, 'invalid measurements are rejected');
  assert.equal(
    adapter.heightFor(message('m2', 'x'.repeat(5000))),
    estimateMessageHeight(message('m2', 'x'.repeat(5000))) + ROW_GAP_PX,
  );
});

test('estimate grows with content and stays in its clamp band', () => {
  const small = estimateMessageHeight(message('s', 'hi'));
  const large = estimateMessageHeight(message('l', 'word '.repeat(400)));
  assert.ok(large > small);
  assert.ok(small >= 56 && large <= 1600);

  const empty = estimateMessageHeight({ ...message('e', ''), blocks: [] } as Message);
  assert.ok(empty >= 56);
  const tool = estimateMessageHeight({
    id: 't',
    sessionId: 'ses_example',
    seq: 0,
    at: 0,
    role: 'assistant',
    blocks: [
      { type: 'tool_call', id: 'call-1', name: 'run', output: 'line\n'.repeat(50) },
      { type: 'diff', path: 'example.ts', unified: '+a\n'.repeat(40) },
    ],
  } as unknown as Message);
  assert.ok(tool > large * 0.5 && tool <= 1600, `tool/diff estimate sane, got ${tool}`);
});

test('threshold constant guards the non-virtual path', () => {
  // 50 (not the former 150/300): the 100-message remote session-open scenario
  // and the 250-message browser-bench scenario must both virtualize; rich
  // rows beyond ~50 messages cost hundreds of ms under 4× CPU slowdown.
  assert.equal(VIRTUAL_TRANSCRIPT_THRESHOLD, 50);
  assert.ok(VIRTUAL_TRANSCRIPT_THRESHOLD < 100, '100-message scenario is above the threshold');
  assert.ok(VIRTUAL_TRANSCRIPT_THRESHOLD < 250, '250-message scenario is above the threshold');
});

test('computeWindowWithOffsets matches computeWindow; wrong-length offsets fall back', () => {
  const heights = [50, 150, 50, 200, 50, 90, 90];
  const input = { count: heights.length, heights, scrollTop: 210, viewportHeight: 100, overscan: 1 };
  assert.deepEqual(computeWindowWithOffsets(input, prefixOffsets(heights)), computeWindow(input));
  // Offsets built for a different count are rebuilt from heights, never trusted.
  assert.deepEqual(computeWindowWithOffsets(input, prefixOffsets([10, 10])), computeWindow(input));
  assert.deepEqual(computeWindowWithOffsets(input, []), computeWindow(input));
  // Empty list stays empty regardless of offsets.
  assert.deepEqual(
    computeWindowWithOffsets({ count: 0, heights: [], scrollTop: 0, viewportHeight: 600 }, [0]),
    {
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    },
  );
});

test('window computer: identical results to computeWindow across varied inputs, one prefix build', () => {
  // Deterministic pseudo-random heights (LCG) — property-style loop without
  // a fuzzer dependency: every scroll position / focus / floor combination
  // must agree exactly with the pure function.
  let seed = 123456789;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const heights = Array.from({ length: 200 }, () => 40 + Math.floor(next() * 400));
  const computer = createWindowComputer(heights);
  const total = heights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < 250; i += 1) {
    const input = {
      count: heights.length,
      heights,
      scrollTop: Math.floor(next() * total * 1.2),
      viewportHeight: 200 + Math.floor(next() * 900),
      overscan: Math.floor(next() * 12),
      ...(i % 5 === 0 ? { focusIndex: Math.floor(next() * heights.length) } : {}),
      ...(i % 7 === 0 ? { startFloor: Math.floor(next() * heights.length) } : {}),
    };
    assert.deepEqual(computer.compute(input), computeWindow(input), `case ${i}`);
  }
  assert.equal(computer.prefixBuildCount, 1, 'same heights identity reuses offsets across every compute');
});

test('window computer: new heights array (changed heights) rebuilds offsets and yields new geometry', () => {
  const heights = uniform(100, 100);
  const computer = createWindowComputer();
  const base = { count: 100, heights, scrollTop: 0, viewportHeight: 300, overscan: 0 };
  const before = computer.compute(base);
  assert.equal(before.totalHeightPx, 10_000);
  assert.equal(computer.prefixBuildCount, 1);
  computer.compute(base);
  assert.equal(computer.prefixBuildCount, 1, 'same array identity does not rebuild');

  // The view's contract: a height change arrives as a NEW array.
  const changed = [...heights];
  changed[0] = 500;
  const after = computer.compute({ ...base, heights: changed });
  assert.equal(computer.prefixBuildCount, 2, 'new array identity rebuilds exactly once');
  assert.equal(after.totalHeightPx, 10_400);
  assert.deepEqual(after, computeWindow({ ...base, heights: changed }));

  // Count changes also invalidate even on the same array.
  const truncated = computer.compute({ ...base, heights: changed, count: 10 });
  assert.equal(computer.prefixBuildCount, 3);
  assert.equal(truncated.totalHeightPx, 10_400 - 90 * 100);
  assert.deepEqual(truncated, computeWindow({ ...base, heights: changed, count: 10 }));
});

test('window computer: in-place mutation of the same array is not picked up (documented contract)', () => {
  // Identity is the cache key by design (see createWindowComputer docs):
  // callers must pass a new array when heights change — transcript-view
  // rebuilds its heights array via useMemo on every message/measurement
  // change, so this never bites there.
  const heights = uniform(10, 100);
  const computer = createWindowComputer(heights);
  const input = { count: 10, heights, scrollTop: 0, viewportHeight: 200, overscan: 0 };
  assert.equal(computer.compute(input).totalHeightPx, 1000);
  heights[0] = 900;
  assert.equal(computer.compute(input).totalHeightPx, 1000, 'stale until a new array is passed');
  assert.equal(computer.prefixBuildCount, 1);
  assert.equal(computer.compute({ ...input, heights: [...heights] }).totalHeightPx, 1800);
});
