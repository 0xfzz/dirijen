/**
 * MODELED (scroll orchestration) + DIRECT (pure policy helpers) — mirrors the
 * transcript reading loop in `src/client/thread/transcript-view.tsx`
 * (`onScroll`, `jumpToLatest`/settle, `scheduleLayoutSnap`, top-edge older
 * paging) and `use-transcript-scroll-input.ts` (wheel/touch unpin and paging),
 * importing the rules from `src/client/thread/transcript-scroll-policy.ts`
 * directly (`autoFollowOnScroll`, `detectUserScrollUpDecision`,
 * `layoutGrowthSnapDecision`, `layoutSettlingScrollDecision`,
 * `wheelScrollDecision`, `touchMoveDecision`, `jumpSettleStep`,
 * `shouldLoadOlderAtScroll`).
 *
 * Why the regression trace is reachable: `scrollbarUp(195)` moves the
 * viewport up 5px from the bottom (inside `AUTO_FOLLOW_THRESHOLD = 8`) before
 * the async scroll event reaches React. `streamGrowth()` then appends content
 * (scrollHeight 300 -> 400). The deferred rAF snap calls
 * `detectUserScrollUpDecision` before snapping, and the scroll-event path calls
 * `autoFollowOnScroll` / `layoutGrowthSnapDecision`; removing either guard
 * lets the reader get yanked back to the bottom (`upwardIntentNeverSnaps` /
 * `smallUpwardMoveUnpins`).
 *
 * State: `scrollHeight` (300|400), `clientHeight` (100|80), `scrollTop`
 * presets `{0,195,200,220,300,320}` (clamped to max scroll),
 * `metricsScrollTop` / `metricsScrollHeight` (last observed scroll event),
 * `autoFollow`, `upwardIntent` (set by upward movement, cleared only by
 * downward motion into the bottom band, a snap that lands at bottom, or an
 * explicit jump), `pendingLayoutSnap` (layout-settle rAF pending; passed as
 * `layoutSettling`), `jumpActive`, `older` paging enum
 * (`idle0|loading1|idle1|loading2|idle2|exhausted` — request count 0..2,
 * single-flight, retryable failure, exhausted cursor), `lastAction` (encodes
 * action and snap outcome).
 * Actions: `userWheelUp(delta)`, `userTouchUp(deltaFromStart)`,
 * `scrollbarUp(top)`, `keyboardUp()`, `scrollbarDown()`, `scrollEvent`,
 * `streamGrowth`, `resizeViewport(height)`, `rafSnap`, `jumpToLatest`,
 * `jumpStep` (runs the production `jumpSettleStep` loop to completion with
 * the production attempt cap), `jumpCancel`, `resolveOlder`, `exhaustOlder`,
 * `rejectOlder`, `switchSession`.
 * Bounds: one abstract transcript, 1 content growth (300->400), 2 viewport
 * heights, 2 older page requests, jump settle bounded by `JUMP_MAX_ATTEMPTS`
 * (12) and `JUMP_SETTLED_FRAMES` (2). Viewport resize during an active jump is
 * excluded. At most one unobserved scroll position change is pending between
 * scroll events (coalesced multi-move sequences before a scroll event are
 * excluded; the implementation only observes `metricsScrollTop` from the last
 * event). No constraints or symmetry reductions.
 * Properties: `upwardIntentNeverSnaps`, `snapClearsUpwardIntent`,
 * `snapOnlyWhenFollowing`,
 * `scrollUpDetectedBeforeGrowthSnap`, `smallUpwardMoveUnpins`,
 * `topPagingSingleFlightAndProgress`, `jumpSettlesBounded`. Boundary-constant
 * parity (thresholds, `JUMP_MAX_ATTEMPTS = 12`) lives in
 * `packages/web/test/transcript-scroll-helpers.test.ts`.
 * Blocking reason / source mapping: `transcript-view.tsx` is a React/JSX
 * component importing `@dirijen/web-sdk/ui` (whose dependency graph exceeds
 * tla-ts's spec budget) and `use-transcript-scroll-input.ts` exports React
 * hooks that cannot be called outside a React renderer. The pure decisions
 * both delegate to (`transcript-scroll-policy.ts` and
 * `transcript-view-types.ts`) are imported directly above; the bounded
 * scroll/jump/older orchestration transitions below mirror `onScroll`,
 * `jumpToLatest`/settle, `scheduleLayoutSnap`, and top-edge paging in
 * `transcript-view.tsx` plus wheel/touch handling in
 * `use-transcript-scroll-input.ts`.
 * Exclusions: browser momentum/kinematics, CSS layout, actual React
 * scheduling, pointer hardware coalescing, virtual row geometry and prepend
 * anchor restoration (separate `virtual-transcript.tla.ts`), pinned-pill
 * rendering.
 */
import { TLA } from 'tla-ts';
import {
  autoFollowOnScroll,
  detectUserScrollUpDecision,
  JUMP_MAX_ATTEMPTS,
  jumpSettleStep,
  layoutGrowthSnapDecision,
  layoutSettlingScrollDecision,
  shouldLoadOlderAtScroll,
  touchMoveDecision,
  wheelScrollDecision,
} from '../src/client/thread/transcript-scroll-policy.ts';
import { AUTO_FOLLOW_THRESHOLD } from '../src/client/thread/transcript-view-types.ts';

type ScrollHeightPreset = 300 | 400;
type ClientHeightPreset = 100 | 80;
type ScrollTopPreset = 0 | 195 | 200 | 220 | 300 | 320;
type OlderState = 'idle0' | 'loading1' | 'idle1' | 'loading2' | 'idle2' | 'exhausted1' | 'exhausted2';
type ActionKind =
  | 'other'
  | 'gesture_up'
  | 'scrollbar_up'
  | 'keyboard_up'
  | 'scroll_event'
  | 'snap'
  | 'jump_start'
  | 'jump_done'
  | 'jump_capped'
  | 'older_settle'
  | 'session_switch';

let scrollHeight: ScrollHeightPreset = 300;
let clientHeight: ClientHeightPreset = 100;
let scrollTop: ScrollTopPreset = 200;
let metricsScrollTop: ScrollTopPreset = 200;
let metricsScrollHeight: ScrollHeightPreset = 300;
let autoFollow = true;
let upwardIntent = false;
let pendingLayoutSnap = false;
let jumpActive = false;
let older: OlderState = 'idle0';
let lastAction: ActionKind = 'other';

const maxScroll = (): number => Math.max(0, scrollHeight - clientHeight);
const distanceAt = (top: number): number => scrollHeight - top - clientHeight;
const currentDistance = (): number => distanceAt(scrollTop);
const bottomPreset = (): ScrollTopPreset => {
  const max = maxScroll();
  if (max <= 0) return 0;
  if (max <= 195) return 195;
  if (max <= 200) return 200;
  if (max <= 220) return 220;
  if (max <= 300) return 300;
  return 320;
};
const hasOlderOf = (state: OlderState): boolean => state !== 'exhausted1' && state !== 'exhausted2';
const loadingOf = (state: OlderState): boolean => state === 'loading1' || state === 'loading2';
const requestsOf = (state: OlderState): number => {
  if (state === 'idle0') return 0;
  if (state === 'loading1' || state === 'idle1' || state === 'exhausted1') return 1;
  return 2;
};

const applyBottomSnap = (): boolean => {
  const bottom = bottomPreset();
  const moved = scrollTop !== bottom;
  scrollTop = bottom;
  metricsScrollTop = bottom;
  metricsScrollHeight = scrollHeight;
  upwardIntent = false;
  return moved;
};

const cancelUserScrollModel = (): void => {
  jumpActive = false;
  pendingLayoutSnap = false;
};

const startOlderRequest = (): boolean => {
  if (older === 'idle0') {
    older = 'loading1';
    return true;
  }
  if (older === 'idle1') {
    older = 'loading2';
    return true;
  }
  return false;
};

export const userWheelUp = (deltaY: -5 | -30) => {
  const decision = wheelScrollDecision({
    deltaY,
    scrollTop,
    hasOlder: hasOlderOf(older),
    loadingOlder: loadingOf(older),
  });
  cancelUserScrollModel();
  lastAction = 'gesture_up';
  if (decision.unpins) {
    autoFollow = false;
    upwardIntent = true;
  }
  if (decision.requestsOlder) startOlderRequest();
};

export const userTouchUp = (deltaFromStart: 5 | 25) => {
  const decision = touchMoveDecision({
    deltaFromStart,
    scrollTop,
    hasOlder: hasOlderOf(older),
    loadingOlder: loadingOf(older),
  });
  cancelUserScrollModel();
  lastAction = 'gesture_up';
  if (decision.unpins) {
    autoFollow = false;
    upwardIntent = true;
  }
  if (decision.requestsOlder) startOlderRequest();
};

export const scrollbarUp = (top: 0 | 195) => {
  if (scrollTop !== metricsScrollTop) return;
  if (top >= scrollTop || top > maxScroll()) return;
  cancelUserScrollModel();
  scrollTop = top;
  upwardIntent = true;
  lastAction = 'scrollbar_up';
};

export const keyboardUp = () => {
  if (scrollTop !== metricsScrollTop) return;
  if (0 >= scrollTop) return;
  scrollTop = 0;
  upwardIntent = true;
  lastAction = 'keyboard_up';
};

export const scrollbarDown = () => {
  if (scrollTop !== metricsScrollTop) return;
  const bottom = bottomPreset();
  if (bottom <= scrollTop) return;
  scrollTop = bottom;
  if (bottom >= metricsScrollTop - 0.5 || distanceAt(bottom) <= 0.5) upwardIntent = false;
  lastAction = 'other';
};

export const streamGrowth = () => {
  if (scrollHeight >= 400) return;
  scrollHeight = 400;
  pendingLayoutSnap = true;
  lastAction = 'other';
};

export const resizeViewport = (height: ClientHeightPreset) => {
  if (jumpActive) return;
  if (height === clientHeight) return;
  clientHeight = height;
  pendingLayoutSnap = true;
  if (scrollTop > maxScroll()) scrollTop = bottomPreset();
  if (currentDistance() <= 0.5) upwardIntent = false;
  lastAction = 'other';
};

export const rafSnap = () => {
  if (!pendingLayoutSnap) return;
  const detected = detectUserScrollUpDecision({
    autoFollow,
    scrollTop,
    metricsScrollTop,
    scrollHeight,
    clientHeight,
  });
  pendingLayoutSnap = false;
  if (detected) {
    autoFollow = false;
    upwardIntent = true;
    jumpActive = false;
    lastAction = 'gesture_up';
    return;
  }
  if (autoFollow) {
    const moved = applyBottomSnap();
    lastAction = moved ? 'snap' : 'other';
    return;
  }
  lastAction = 'other';
};

export const jumpToLatest = () => {
  autoFollow = true;
  upwardIntent = false;
  pendingLayoutSnap = false;
  jumpActive = true;
  applyBottomSnap();
  lastAction = 'jump_start';
};

export const jumpStep = () => {
  if (!jumpActive) return;
  let attempts = 0;
  let settledFrames = 0;
  let detected = false;
  let capped = false;
  for (let guard = 0; guard <= JUMP_MAX_ATTEMPTS + 2; guard += 1) {
    if (
      detectUserScrollUpDecision({
        autoFollow,
        scrollTop,
        metricsScrollTop,
        scrollHeight,
        clientHeight,
      })
    ) {
      detected = true;
      break;
    }
    const step = jumpSettleStep({
      distance: currentDistance(),
      settledFrames,
      attempts,
    });
    attempts = step.attempts;
    settledFrames = step.settledFrames;
    if (step.snap) applyBottomSnap();
    if (step.done) break;
    if (attempts >= JUMP_MAX_ATTEMPTS) {
      capped = true;
      break;
    }
  }
  jumpActive = false;
  if (detected) {
    autoFollow = false;
    upwardIntent = true;
    pendingLayoutSnap = false;
    lastAction = 'jump_done';
    return;
  }
  lastAction = capped ? 'jump_capped' : 'jump_done';
};

export const jumpCancel = () => {
  if (!jumpActive) return;
  jumpActive = false;
  pendingLayoutSnap = false;
  lastAction = 'jump_done';
};

export const scrollEvent = () => {
  const prevScrollTop = metricsScrollTop;
  const prevScrollHeight = metricsScrollHeight;
  if (prevScrollTop === scrollTop && prevScrollHeight === scrollHeight) return;
  const distance = currentDistance();
  lastAction = 'scroll_event';
  if (jumpActive) {
    if (distance > 2) applyBottomSnap();
    metricsScrollTop = scrollTop;
    metricsScrollHeight = scrollHeight;
    lastAction = 'jump_start';
    return;
  }
  const settling = layoutSettlingScrollDecision({
    layoutSettling: pendingLayoutSnap,
    autoFollow,
    scrollTop,
    prevScrollTop,
    distance,
  });
  if (settling.handled) {
    if (settling.snap) {
      applyBottomSnap();
      lastAction = 'snap';
    } else {
      metricsScrollTop = scrollTop;
      metricsScrollHeight = scrollHeight;
      lastAction = 'other';
    }
    return;
  }
  if (
    layoutGrowthSnapDecision({
      autoFollow,
      scrollTop,
      prevScrollTop,
      distance,
      clientHeight,
      prevClientHeight: clientHeight,
      scrollHeight,
      prevScrollHeight,
      prevBoxClientHeight: clientHeight,
      prevBoxScrollHeight: prevScrollHeight,
    })
  ) {
    applyBottomSnap();
    lastAction = 'snap';
    return;
  }
  const follow = autoFollowOnScroll({
    autoFollow,
    scrollTop,
    prevScrollTop,
    distance,
  });
  autoFollow = follow.autoFollow;
  if (follow.cancelLayoutSettle) pendingLayoutSnap = false;
  if (distance <= AUTO_FOLLOW_THRESHOLD) upwardIntent = false;
  metricsScrollTop = scrollTop;
  metricsScrollHeight = scrollHeight;
  if (
    shouldLoadOlderAtScroll({
      hasOlder: hasOlderOf(older),
      loadingOlder: loadingOf(older),
      scrollTop,
      isVirtual: true,
      hiddenCount: 0,
    })
  ) {
    startOlderRequest();
  }
};

export const resolveOlder = () => {
  if (!loadingOf(older)) return;
  older = older === 'loading1' ? 'idle1' : 'idle2';
  lastAction = 'older_settle';
};

export const exhaustOlder = () => {
  if (!loadingOf(older)) return;
  older = older === 'loading1' ? 'exhausted1' : 'exhausted2';
  lastAction = 'older_settle';
};

export const rejectOlder = () => {
  if (!loadingOf(older)) return;
  older = older === 'loading1' ? 'idle1' : 'idle2';
  lastAction = 'older_settle';
};

export const switchSession = () => {
  scrollHeight = 300;
  clientHeight = 100;
  scrollTop = 200;
  metricsScrollTop = 200;
  metricsScrollHeight = 300;
  autoFollow = true;
  upwardIntent = false;
  pendingLayoutSnap = false;
  jumpActive = false;
  older = 'idle0';
  lastAction = 'session_switch';
};

export const snapClearsUpwardIntent = () => {
  if (lastAction !== 'snap') return true;
  return upwardIntent === false;
};

export const upwardIntentNeverSnaps = TLA.always((before: { upwardIntent: boolean }) => {
  if (lastAction !== 'snap') return true;
  return !before.upwardIntent;
});

export const snapOnlyWhenFollowing = TLA.always((before: { autoFollow: boolean }) => {
  if (lastAction !== 'snap') return true;
  return before.autoFollow === true;
});

export const scrollUpDetectedBeforeGrowthSnap = TLA.always(
  (before: {
    autoFollow: boolean;
    jumpActive: boolean;
    scrollTop: ScrollTopPreset;
    metricsScrollTop: ScrollTopPreset;
    scrollHeight: ScrollHeightPreset;
    clientHeight: ClientHeightPreset;
  }) => {
    if (before.jumpActive) return true;
    const pendingUp =
      before.autoFollow &&
      before.scrollTop < before.metricsScrollTop - 0.5 &&
      before.scrollHeight - before.scrollTop - before.clientHeight > 0.5;
    if (!pendingUp) return true;
    if (lastAction === 'snap') return false;
    if (lastAction === 'gesture_up') return autoFollow === false;
    if (lastAction === 'scroll_event') return autoFollow === false;
    return true;
  },
);

export const smallUpwardMoveUnpins = TLA.always(
  (before: { autoFollow: boolean; jumpActive: boolean; metricsScrollTop: ScrollTopPreset }) => {
    if (lastAction === 'gesture_up' && before.autoFollow) return autoFollow === false;
    if (lastAction === 'scroll_event' && !before.jumpActive && before.autoFollow) {
      if (scrollTop < before.metricsScrollTop - 0.5 && currentDistance() > 0.5) {
        return autoFollow === false;
      }
    }
    return true;
  },
);

export const topPagingSingleFlightAndProgress = TLA.always((before: { older: OlderState }) => {
  if (lastAction === 'session_switch') return true;
  if (requestsOf(older) > 2) return false;
  if (loadingOf(older) && requestsOf(older) === 0) return false;
  if (loadingOf(before.older) && loadingOf(older) && older !== before.older) return false;
  if (!hasOlderOf(before.older) && older !== before.older) return false;
  if (lastAction === 'older_settle') {
    if (loadingOf(older) || requestsOf(older) !== requestsOf(before.older)) return false;
  }
  if (lastAction === 'gesture_up' || lastAction === 'scroll_event') {
    if (requestsOf(older) < requestsOf(before.older) || requestsOf(older) > requestsOf(before.older) + 1) {
      return false;
    }
  }
  return true;
});

export const jumpSettlesBounded = () => {
  if (lastAction === 'jump_capped') return false;
  if (lastAction === 'jump_start') return jumpActive === true;
  if (lastAction === 'jump_done') return jumpActive === false;
  if (lastAction === 'gesture_up' || lastAction === 'scrollbar_up') return jumpActive === false;
  return true;
};
