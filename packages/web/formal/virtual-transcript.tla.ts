/**
 * DIRECT (pure geometry/adapter/anchor helpers) + MODELED (measurement +
 * anchor-restore commit loop) — exercises
 * `packages/web/src/client/thread/virtual-transcript.ts`
 * (`prefixOffsets`, `offsetForIndex`, `indexAtOffset`, `estimateMessageHeight`,
 * `createVirtualTranscriptAdapter`, `computeWindow`, `createWindowComputer`)
 * and `transcript-anchor.ts` (`captureScrollAnchor`, `planAnchorRestore`,
 * `shouldSuppressAnchor`, `prependedCount`, `focusSettleScrollTop`) directly.
 *
 * State: `lastCase` selects one of 18 pure edge-contract scenarios
 * (`caseHolds` records the result), plus a bounded reading-loop state:
 * `prependCount` 0..2 (4-row universe `r1..r4`, base mounted tail `r3..r4`),
 * `stage` (`estimate` -> `measured` via `MEASURED_HEIGHTS`), `scrollTop`
 * (user presets 0/120, then commit deltas), `commitCount` 0..2, captured
 * anchor (row fixed to `r3`, `anchorPrepend` none/0/1/2, `anchorScroll` 0/120,
 * `anchorStage`), `revealOlderAtTop`, `lastCommitKind`.
 * Actions: `checkVirtualCase`, `scrollTo(top)`, `prependOlder(reveal)`,
 * `measureOnly`, `commitCycle`, `switchSession`.
 * Bounds: 4 rows, effective heights include `ROW_GAP_PX`, viewport 180,
 * overscan 1, at most 2 prepends and 2 commits; production focus/floor inputs
 * are pure `computeWindow` parameters covered exhaustively by the case suite
 * (not stateful in this model).
 * Properties: `windowGeometryConserved`, `visibleRangeMounted`,
 * `focusAndFloorContracts`, `offsetIndexRoundTrip`,
 * `adapterHeightStableAndGapIncluded`, `windowComputerCacheParity`,
 * `anchorPreservesReadingRow`, `anchorUsesModelWhenUnmounted`,
 * `prependPreservesAnchorOrRevealsTop`, `noRenderLoop`, `virtualCasesHold`.
 * Blocking reason / source mapping: the measurement + anchor-restore commit
 * loop lives inside React layout-effect hooks in
 * `use-transcript-virtual-effects.ts` (`useVirtualRowMeasurement` uses
 * `ResizeObserver`/`querySelectorAll`; `usePendingVirtualFocus` uses
 * `CSS.escape`/`scrollIntoView`; `useTranscriptScrollAnchor` is a React hook)
 * and DOM rect sync in `use-transcript-virtual-sync.ts`, none of which are
 * callable under tla-ts's non-React/DOM-less realm. The pure geometry,
 * adapter, and anchor-selection helpers those hooks call
 * (`virtual-transcript.ts`, `transcript-anchor.ts`) are imported directly
 * above; the bounded commit loop below uses production `planAnchorRestore` /
 * `computeWindow` etc. and models only the hook scheduling.
 * Exclusions: DOM `ResizeObserver` timing, CSS rendering, smooth-scroll
 * animation, focus/floor state transitions beyond pure contracts, React
 * commit scheduling.
 */
import type { Message } from '@dirijen/web-sdk';
import {
  captureScrollAnchor,
  focusSettleScrollTop,
  planAnchorRestore,
  prependedCount,
  shouldSuppressAnchor,
} from '../src/client/thread/transcript-anchor.ts';
import {
  computeWindow,
  createVirtualTranscriptAdapter,
  createWindowComputer,
  estimateMessageHeight,
  indexAtOffset,
  offsetForIndex,
  prefixOffsets,
  ROW_GAP_PX,
  type VirtualWindow,
} from '../src/client/thread/virtual-transcript.ts';

type RowId = 'r1' | 'r2' | 'r3' | 'r4';
type PrependCount = 0 | 1 | 2;
type Stage = 'estimate' | 'measured';

const mkRow = (id: RowId, text: string): Message =>
  ({
    id,
    sessionId: 's1',
    seq: Number(id.slice(1)),
    at: 1,
    role: 'assistant',
    blocks: [{ type: 'text', text }],
  }) as Message;

const ROWS: Message[] = [
  mkRow('r1', 'short'),
  mkRow('r2', 'a\nb\nc'),
  mkRow('r3', 'x'.repeat(200)),
  mkRow('r4', 'short'),
];
const ESTIMATES = ROWS.map(estimateMessageHeight);
const ESTIMATE_HEIGHTS = ESTIMATES.map((height) => height + ROW_GAP_PX);
const MEASURED_HEIGHTS = [120, 220, 340, 150].map((height) => height + ROW_GAP_PX);
const LOOP_VIEWPORT = 180;
const LOOP_OVERSCAN = 1;

const activeStart = (prepend: PrependCount): number => 2 - prepend;
const activeRows = (prepend: PrependCount): Message[] => ROWS.slice(activeStart(prepend));
const activeHeights = (prepend: PrependCount, stage: Stage): number[] => {
  const start = activeStart(prepend);
  const all = stage === 'measured' ? MEASURED_HEIGHTS : ESTIMATE_HEIGHTS;
  return all.slice(start);
};

const clampNumber = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const windowFor = (
  prepend: PrependCount,
  stage: Stage,
  scrollTop: number,
  viewportHeight = LOOP_VIEWPORT,
  overscan = LOOP_OVERSCAN,
  focusIndex?: number,
  startFloor?: number,
): VirtualWindow =>
  computeWindow({
    count: activeRows(prepend).length,
    heights: activeHeights(prepend, stage),
    scrollTop,
    viewportHeight,
    overscan,
    focusIndex,
    startFloor,
  });

type VirtualCase =
  | 'geometry_empty'
  | 'geometry_conserved'
  | 'offset_boundaries'
  | 'visible_range'
  | 'focus_widens'
  | 'floor_widens'
  | 'clear_floor_pure'
  | 'adapter_measured_wins'
  | 'window_computer_parity'
  | 'anchor_capture_viewport'
  | 'anchor_capture_model_fallback'
  | 'anchor_nonvirtual'
  | 'anchor_reveal_top'
  | 'anchor_row_delta'
  | 'anchor_model_delta'
  | 'anchor_sync'
  | 'anchor_suppress'
  | 'prepend_count_cases'
  | 'focus_settle';

let lastCase: VirtualCase | 'none' = 'none';
let caseHolds = true;

const sameWindow = (a: VirtualWindow, b: VirtualWindow): boolean =>
  a.startIndex === b.startIndex &&
  a.endIndex === b.endIndex &&
  a.topSpacerPx === b.topSpacerPx &&
  a.bottomSpacerPx === b.bottomSpacerPx &&
  a.totalHeightPx === b.totalHeightPx;

const geometryOk = (prepend: PrependCount, stage: Stage, scrollTop: number): boolean => {
  const heights = activeHeights(prepend, stage);
  const win = windowFor(prepend, stage, scrollTop);
  if (win.topSpacerPx < 0 || win.bottomSpacerPx < 0) return false;
  if (win.startIndex < 0 || win.endIndex > heights.length || win.startIndex > win.endIndex) return false;
  let sum = 0;
  for (let i = win.startIndex; i < win.endIndex; i += 1) sum += heights[i] as number;
  if (Math.abs(win.topSpacerPx + sum + win.bottomSpacerPx - win.totalHeightPx) > 0.001) return false;
  const total = heights.reduce((acc, h) => acc + h, 0);
  return Math.abs(win.totalHeightPx - total) <= 0.001;
};

const evaluateVirtualCase = (id: VirtualCase): boolean => {
  if (id === 'geometry_empty') {
    const win = computeWindow({ count: 0, heights: [], scrollTop: 100, viewportHeight: 100 });
    return (
      win.startIndex === 0 &&
      win.endIndex === 0 &&
      win.topSpacerPx === 0 &&
      win.bottomSpacerPx === 0 &&
      win.totalHeightPx === 0
    );
  }
  if (id === 'geometry_conserved') {
    const scrolls = [0, 120, 9999];
    for (const prepend of [0, 1, 2] as PrependCount[]) {
      for (const stage of ['estimate', 'measured'] as Stage[]) {
        for (const scrollTop of scrolls) {
          if (!geometryOk(prepend, stage, scrollTop)) return false;
        }
      }
    }
    return true;
  }
  if (id === 'offset_boundaries') {
    const heights = [50, 150, 50, 200];
    const expected = [0, 50, 200, 250, 450];
    const prefixes = prefixOffsets(heights);
    if (prefixes.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i += 1) {
      if (prefixes[i] !== expected[i]) return false;
    }
    if (offsetForIndex(heights, -1) !== 0 || offsetForIndex(heights, 0) !== 0) return false;
    if (offsetForIndex(heights, 1) !== 50 || offsetForIndex(heights, 2) !== 200) return false;
    if (offsetForIndex(heights, 4) !== 450 || offsetForIndex(heights, 5) !== 450) return false;
    if (indexAtOffset(heights, 0) !== 0 || indexAtOffset(heights, 49.99) !== 0) return false;
    if (indexAtOffset(heights, 50) !== 1 || indexAtOffset(heights, 199) !== 1) return false;
    if (indexAtOffset(heights, 200) !== 2 || indexAtOffset(heights, 449) !== 3) return false;
    if (indexAtOffset(heights, 5000) !== 3) return false;
    if (indexAtOffset([], 10) !== 0 || offsetForIndex([], 3) !== 0) return false;
    const emptyPrefix = prefixOffsets([], 0);
    return emptyPrefix.length === 1 && emptyPrefix[0] === 0;
  }
  if (id === 'visible_range') {
    const heights = activeHeights(1, 'estimate');
    const win = windowFor(1, 'estimate', 120, 100, 1);
    const total = win.totalHeightPx;
    const maxScroll = Math.max(0, total - 100);
    const scrollTop = clampNumber(120, 0, maxScroll);
    const firstVisible = indexAtOffset(heights, scrollTop);
    const lastVisible = indexAtOffset(heights, Math.max(0, Math.min(total, scrollTop + 100 - 1)));
    return firstVisible >= win.startIndex && lastVisible < win.endIndex && win.startIndex <= win.endIndex - 1;
  }
  if (id === 'focus_widens') {
    const win = windowFor(2, 'measured', 0, 100, 1, 2);
    return win.startIndex <= 2 && 2 < win.endIndex && win.startIndex <= Math.max(0, 2 - 1);
  }
  if (id === 'floor_widens') {
    const base = windowFor(2, 'measured', 400, 100, 1);
    const floored = windowFor(2, 'measured', 400, 100, 1, undefined, 0);
    return (
      base.startIndex > 0 &&
      floored.startIndex === 0 &&
      floored.startIndex <= base.startIndex &&
      floored.endIndex >= base.endIndex
    );
  }
  if (id === 'clear_floor_pure') {
    const base = windowFor(2, 'measured', 400, 100, 1, undefined, undefined);
    const withClearedFloor = computeWindow({
      count: activeRows(2).length,
      heights: activeHeights(2, 'measured'),
      scrollTop: 400,
      viewportHeight: 100,
      overscan: 1,
      focusIndex: undefined,
      startFloor: undefined,
    });
    return base.startIndex > 0 && sameWindow(base, withClearedFloor);
  }
  if (id === 'adapter_measured_wins') {
    const cache = new Map<string, number>();
    const adapter = createVirtualTranscriptAdapter(cache);
    if (adapter.heightFor(ROWS[2] as Message) !== (ESTIMATES[2] as number) + ROW_GAP_PX) return false;
    if (adapter.recordMeasured('r3', 0)) return false;
    if (adapter.recordMeasured('r3', -1)) return false;
    if (adapter.recordMeasured('r3', Number.NaN)) return false;
    if (adapter.recordMeasured('r3', Number.POSITIVE_INFINITY)) return false;
    if (!adapter.recordMeasured('r3', 340)) return false;
    if (adapter.heightFor(ROWS[2] as Message) !== 340 + ROW_GAP_PX) return false;
    if (adapter.recordMeasured('r3', 342)) return false;
    if (!adapter.recordMeasured('r3', 345)) return false;
    if (adapter.measuredHeight('r3') !== 345) return false;
    if (adapter.measuredHeight('missing') !== undefined) return false;
    const stableA = adapter.heightFor(ROWS[2] as Message);
    const stableB = adapter.heightFor(ROWS[2] as Message);
    return stableA === stableB && stableA === 345 + ROW_GAP_PX;
  }
  if (id === 'window_computer_parity') {
    const heightsA = activeHeights(2, 'estimate');
    const computer = createWindowComputer(heightsA);
    // Declared-return accessor: TS would otherwise narrow the getter to a
    // literal after the first `!== 1` guard and flag the later `!== 2` check.
    const buildCount = (): number => computer.prefixBuildCount;
    const inputA = {
      count: 4,
      heights: heightsA,
      scrollTop: 120,
      viewportHeight: 100,
      overscan: 1,
    };
    const first = computer.compute(inputA);
    if (!sameWindow(first, computeWindow(inputA))) return false;
    if (buildCount() !== 1) return false;
    const second = computer.compute(inputA);
    if (!sameWindow(second, computeWindow(inputA))) return false;
    if (buildCount() !== 1) return false;
    const heightsB = heightsA.slice();
    const inputB = { ...inputA, heights: heightsB };
    const third = computer.compute(inputB);
    if (!sameWindow(third, computeWindow(inputB))) return false;
    if (buildCount() !== 2) return false;
    const inputC = { ...inputB, count: 3 };
    const fourth = computer.compute(inputC);
    return sameWindow(fourth, computeWindow(inputC)) && buildCount() === 3;
  }
  if (id === 'anchor_capture_viewport') {
    const messages = activeRows(1);
    const heights = activeHeights(1, 'estimate');
    const snap = captureScrollAnchor({
      rows: [
        { id: 'r2', top: -20, bottom: 30 },
        { id: 'r3', top: 60, bottom: 200 },
        { id: 'r4', top: 200, bottom: 260 },
      ],
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      scrollerBottom: 100,
      bodyTop: 0,
    });
    return snap !== null && snap.id === 'r2' && snap.viewOffset === -20 && snap.modelOffset === 0;
  }
  if (id === 'anchor_capture_model_fallback') {
    const messages = activeRows(0);
    const heights = activeHeights(0, 'estimate');
    const bodyTop = 300;
    const snap = captureScrollAnchor({
      rows: [],
      messages,
      effectiveHeights: heights,
      scrollerTop: 0,
      scrollerBottom: LOOP_VIEWPORT,
      bodyTop,
    });
    const index = Math.min(messages.length - 1, indexAtOffset(heights, Math.max(0, bodyTop)));
    const offset = offsetForIndex(heights, index);
    return (
      snap !== null &&
      snap.id === messages[index]?.id &&
      snap.viewOffset === offset - bodyTop &&
      snap.modelOffset === bodyTop - offset
    );
  }
  if (id === 'anchor_nonvirtual') {
    const messages = activeRows(1);
    const heights = activeHeights(1, 'estimate');
    const snap = captureScrollAnchor({
      rows: [{ id: 'r3', top: 75, bottom: 180 }],
      messages,
      effectiveHeights: heights,
      scrollerTop: 50,
      scrollerBottom: 150,
      bodyTop: null,
    });
    const empty = captureScrollAnchor({
      rows: [],
      messages,
      effectiveHeights: heights,
      scrollerTop: 50,
      scrollerBottom: 150,
      bodyTop: null,
    });
    return (
      snap !== null &&
      snap.id === 'r3' &&
      snap.viewOffset === 25 &&
      snap.modelOffset === undefined &&
      empty === null
    );
  }
  if (id === 'anchor_reveal_top') {
    const plan = planAnchorRestore({
      anchor: { id: 'r3', viewOffset: 10, modelOffset: -40 },
      messages: activeRows(1),
      effectiveHeights: activeHeights(1, 'estimate'),
      scrollerTop: 0,
      rowTop: 60,
      bodyTop: 0,
      isVirtual: true,
      prepended: 1,
      revealOlderAtTop: true,
    });
    return plan.kind === 'reveal_top';
  }
  if (id === 'anchor_row_delta') {
    const plan = planAnchorRestore({
      anchor: { id: 'r3', viewOffset: 10, modelOffset: -40 },
      messages: activeRows(1),
      effectiveHeights: activeHeights(1, 'estimate'),
      scrollerTop: 0,
      rowTop: 25,
      bodyTop: 0,
      isVirtual: true,
      prepended: 0,
      revealOlderAtTop: false,
    });
    return plan.kind === 'row' && plan.delta === 15 && plan.sync && plan.after === 'sync';
  }
  if (id === 'anchor_model_delta') {
    const heights = activeHeights(1, 'estimate');
    const plan = planAnchorRestore({
      anchor: { id: 'r3', viewOffset: 10, modelOffset: -40 },
      messages: activeRows(1),
      effectiveHeights: heights,
      scrollerTop: 37,
      rowTop: null,
      bodyTop: 100,
      isVirtual: true,
      prepended: 0,
      revealOlderAtTop: false,
    });
    const desired = offsetForIndex(heights, 1) - 40;
    return plan.kind === 'model' && plan.delta === desired - 100;
  }
  if (id === 'anchor_sync') {
    const heights = activeHeights(1, 'estimate');
    const modelPlan = planAnchorRestore({
      anchor: { id: 'r3', viewOffset: 10, modelOffset: 0 },
      messages: activeRows(1),
      effectiveHeights: heights,
      scrollerTop: 37,
      rowTop: null,
      bodyTop: offsetForIndex(heights, 1),
      isVirtual: true,
      prepended: 0,
      revealOlderAtTop: false,
    });
    const rowPlan = planAnchorRestore({
      anchor: { id: 'r3', viewOffset: 10, modelOffset: 0 },
      messages: activeRows(1),
      effectiveHeights: heights,
      scrollerTop: 0,
      rowTop: 10,
      bodyTop: 0,
      isVirtual: true,
      prepended: 0,
      revealOlderAtTop: false,
    });
    return modelPlan.kind === 'sync' && rowPlan.kind === 'capture';
  }
  if (id === 'anchor_suppress') {
    const base = {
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
    if (shouldSuppressAnchor(base)) return false;
    for (const key of [
      'autoFollow',
      'jumping',
      'pendingExpandHeight',
      'pendingFocusMessageId',
      'pendingTaskJump',
      'virtualFocus',
      'suppressAnchor',
    ] as const) {
      if (!shouldSuppressAnchor({ ...base, [key]: true })) return false;
    }
    if (!shouldSuppressAnchor({ ...base, wasVirtual: false })) return false;
    return !shouldSuppressAnchor({ ...base, isVirtual: false, wasVirtual: false });
  }
  if (id === 'prepend_count_cases') {
    return (
      prependedCount(activeRows(1), 'r3') === 1 &&
      prependedCount(activeRows(0), 'r3') === 0 &&
      prependedCount(activeRows(0), 'r2') === -1 &&
      prependedCount(activeRows(2), 'r1') === 0 &&
      prependedCount(activeRows(0), null) === -1
    );
  }
  const heights = [50, 100, 150, 200];
  return (
    focusSettleScrollTop(heights, 2, 100) === 100 &&
    focusSettleScrollTop(heights, 0, 100) === 0 &&
    focusSettleScrollTop(heights, 1, 400) === 0
  );
};

export const checkVirtualCase = (id: VirtualCase) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluateVirtualCase(id);
};

type CommitKind = 'none' | 'reveal' | 'row' | 'model' | 'sync' | 'capture' | 'oscillate';
type ScrollPreset = 0 | 120;
type AnchorPrepend = 'none' | 0 | 1 | 2;

let prependCount: PrependCount = 0;
let stage: Stage = 'estimate';
let scrollTop = 120;
let commitCount: 0 | 1 | 2 = 0;
let anchorPrepend: AnchorPrepend = 'none';
let anchorScroll: ScrollPreset = 120;
let anchorStage: Stage = 'estimate';
let revealOlderAtTop = false;
let lastCommitKind: CommitKind = 'none';

export const scrollTo = (top: ScrollPreset) => {
  scrollTop = top;
  anchorPrepend = prependCount;
  anchorScroll = top;
  anchorStage = stage;
  if (top > 16) revealOlderAtTop = false;
  lastCommitKind = 'none';
};

export const prependOlder = (reveal: boolean) => {
  if (prependCount >= 2) return;
  prependCount = (prependCount + 1) as PrependCount;
  revealOlderAtTop = reveal;
  lastCommitKind = 'none';
};

export const measureOnly = () => {
  if (stage === 'measured') return;
  stage = 'measured';
  lastCommitKind = 'none';
};

export const switchSession = () => {
  prependCount = 0;
  stage = 'estimate';
  scrollTop = 120;
  commitCount = 0;
  anchorPrepend = 'none';
  anchorScroll = 120;
  anchorStage = 'estimate';
  revealOlderAtTop = false;
  lastCommitKind = 'none';
};

const maxScrollFor = (heights: number[]): number => {
  const total = heights.reduce((acc, h) => acc + h, 0);
  return Math.max(0, total - LOOP_VIEWPORT);
};

export const commitCycle = () => {
  if (commitCount >= 2) return;
  const nextStage: Stage = 'measured';
  const curRows = activeRows(prependCount);
  const curHeights = activeHeights(prependCount, nextStage);
  let kind: CommitKind = 'capture';
  let resolved = scrollTop;
  let revealCleared = revealOlderAtTop;
  let clearAnchor = false;

  if (anchorPrepend !== 'none') {
    const capHeights = activeHeights(anchorPrepend, anchorStage);
    const capOffset = offsetForIndex(capHeights, anchorPrepend);
    const anchorViewOffset = capOffset - anchorScroll;
    const anchorModelOffset = anchorScroll - capOffset;
    const curOffset = offsetForIndex(curHeights, prependCount);
    const win = computeWindow({
      count: curRows.length,
      heights: curHeights,
      scrollTop,
      viewportHeight: LOOP_VIEWPORT,
      overscan: LOOP_OVERSCAN,
    });
    const rowMounted = prependCount >= win.startIndex && prependCount < win.endIndex;
    const prepended = Math.max(0, prependCount - anchorPrepend);
    const plan = planAnchorRestore({
      anchor: { id: 'r3', viewOffset: anchorViewOffset, modelOffset: anchorModelOffset },
      messages: curRows,
      effectiveHeights: curHeights,
      scrollerTop: scrollTop,
      rowTop: rowMounted ? curOffset : null,
      bodyTop: scrollTop,
      isVirtual: true,
      prepended,
      revealOlderAtTop: revealOlderAtTop && prepended > 0,
    });
    kind = plan.kind === 'reveal_top' ? 'reveal' : plan.kind;
    if (plan.kind === 'reveal_top') {
      resolved = 0;
      revealCleared = false;
      clearAnchor = true;
    } else if (plan.kind === 'row' || plan.kind === 'model') {
      resolved = clampNumber(scrollTop + plan.delta, 0, maxScrollFor(curHeights));
    }
    if (plan.kind !== 'reveal_top') {
      const win2 = computeWindow({
        count: curRows.length,
        heights: curHeights,
        scrollTop: resolved,
        viewportHeight: LOOP_VIEWPORT,
        overscan: LOOP_OVERSCAN,
      });
      const rowMounted2 = prependCount >= win2.startIndex && prependCount < win2.endIndex;
      const plan2 = planAnchorRestore({
        anchor: { id: 'r3', viewOffset: anchorViewOffset, modelOffset: anchorModelOffset },
        messages: curRows,
        effectiveHeights: curHeights,
        scrollerTop: resolved,
        rowTop: rowMounted2 ? curOffset : null,
        bodyTop: resolved,
        isVirtual: true,
        prepended,
        revealOlderAtTop: revealCleared && prepended > 0,
      });
      if (plan2.kind === 'reveal_top') kind = 'oscillate';
      else if ((plan2.kind === 'row' || plan2.kind === 'model') && Math.abs(plan2.delta) > 0.5) {
        kind = 'oscillate';
      }
    }
  }

  stage = nextStage;
  scrollTop = resolved;
  revealOlderAtTop = revealCleared;
  if (clearAnchor) {
    anchorPrepend = 'none';
    anchorScroll = 120;
    anchorStage = 'estimate';
  }
  commitCount = (commitCount + 1) as 0 | 1 | 2;
  lastCommitKind = kind;
};

export const virtualCasesHold = () => lastCase === 'none' || caseHolds;

export const windowGeometryConserved = () => geometryOk(prependCount, stage, scrollTop);

export const visibleRangeMounted = () => {
  const heights = activeHeights(prependCount, stage);
  const win = windowFor(prependCount, stage, scrollTop);
  const total = win.totalHeightPx;
  const clamped = clampNumber(scrollTop, 0, Math.max(0, total - LOOP_VIEWPORT));
  const firstVisible = indexAtOffset(heights, clamped);
  const lastVisible = indexAtOffset(heights, Math.max(0, Math.min(total, clamped + LOOP_VIEWPORT - 1)));
  return firstVisible >= win.startIndex && lastVisible < win.endIndex && win.startIndex <= win.endIndex - 1;
};

export const offsetIndexRoundTrip = () => {
  if (!evaluateVirtualCase('offset_boundaries')) return false;
  const heights = activeHeights(prependCount, stage);
  for (let index = 0; index < heights.length; index += 1) {
    const offset = offsetForIndex(heights, index);
    if (indexAtOffset(heights, offset) !== index) return false;
  }
  return true;
};

export const focusAndFloorContracts = () =>
  evaluateVirtualCase('focus_widens') &&
  evaluateVirtualCase('floor_widens') &&
  evaluateVirtualCase('clear_floor_pure');

export const adapterHeightStableAndGapIncluded = () => evaluateVirtualCase('adapter_measured_wins');

export const windowComputerCacheParity = () => evaluateVirtualCase('window_computer_parity');

/** @always */
export const anchorPreservesReadingRow = (before: {
  scrollTop: number;
  prependCount: PrependCount;
  stage: Stage;
  anchorPrepend: AnchorPrepend;
  anchorScroll: ScrollPreset;
  anchorStage: Stage;
  revealOlderAtTop: boolean;
  commitCount: 0 | 1 | 2;
}) => {
  if (lastCommitKind === 'none' || lastCommitKind === 'oscillate') return true;
  if (lastCommitKind === 'reveal') {
    return scrollTop === 0 && anchorPrepend === 'none';
  }
  if (before.anchorPrepend === 'none') return lastCommitKind === 'capture';
  const capHeights = activeHeights(before.anchorPrepend, before.anchorStage);
  const capOffset = offsetForIndex(capHeights, before.anchorPrepend);
  const anchorViewOffset = capOffset - before.anchorScroll;
  const curHeights = activeHeights(prependCount, stage);
  const curOffset = offsetForIndex(curHeights, prependCount);
  const viewOffsetNow = curOffset - scrollTop;
  return Math.abs(viewOffsetNow - anchorViewOffset) <= 0.5;
};

/** @always */
export const anchorUsesModelWhenUnmounted = (before: {
  scrollTop: number;
  prependCount: PrependCount;
  stage: Stage;
  anchorPrepend: AnchorPrepend;
  anchorScroll: ScrollPreset;
  anchorStage: Stage;
  revealOlderAtTop: boolean;
  commitCount: 0 | 1 | 2;
}) => {
  if (lastCommitKind !== 'row' && lastCommitKind !== 'model') return true;
  if (before.anchorPrepend === 'none') return false;
  const curHeights = activeHeights(prependCount, stage);
  const win = computeWindow({
    count: activeRows(prependCount).length,
    heights: curHeights,
    scrollTop: before.scrollTop,
    viewportHeight: LOOP_VIEWPORT,
    overscan: LOOP_OVERSCAN,
  });
  const rowMounted = prependCount >= win.startIndex && prependCount < win.endIndex;
  return lastCommitKind === 'row' ? rowMounted : !rowMounted;
};

/** @always */
export const prependPreservesAnchorOrRevealsTop = (before: {
  scrollTop: number;
  prependCount: PrependCount;
  anchorPrepend: AnchorPrepend;
  revealOlderAtTop: boolean;
}) => {
  if (lastCommitKind === 'none' || lastCommitKind === 'oscillate') return true;
  if (lastCommitKind === 'reveal') {
    return scrollTop === 0 && revealOlderAtTop === false;
  }
  if (before.prependCount < prependCount) {
    return before.anchorPrepend === 'none' || lastCommitKind !== 'capture';
  }
  return true;
};

export const noRenderLoop = () => lastCommitKind !== 'oscillate' && commitCount <= 2;
