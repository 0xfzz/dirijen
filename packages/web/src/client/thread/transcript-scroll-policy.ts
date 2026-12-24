/**
 * Pure transcript scroll policy decisions: unpin/auto-follow transitions,
 * pending upward-movement detection, layout-snap gating, top-edge older-page
 * triggers, and jump-to-latest settlement. Extracted from `transcript-view.tsx`
 * and `use-transcript-scroll-input.ts` so the DOM hooks stay thin adapters and
 * the rules can be modeled directly.
 */
import { AUTO_FOLLOW_THRESHOLD, PIN_THRESHOLD } from './transcript-view-types.ts';

/** Wheel/touch gesture deltas below this are treated as scroll intent. */
export const WHEEL_UP_DELTA_PX = -1;
export const TOUCH_UNPIN_DELTA_PX = 4;
export const TOUCH_OLDER_DELTA_PX = 24;
/** Top-edge threshold for automatic/wheel older-history paging. */
export const SCROLL_OLDER_TOP_PX = 140;
export const WHEEL_OLDER_TOP_PX = 2;
/** Jump-to-latest settle tolerance and attempt cap. */
export const JUMP_BOTTOM_TOLERANCE_PX = 2;
export const JUMP_SETTLED_FRAMES = 2;
export const JUMP_MAX_ATTEMPTS = 12;
/** Layout/scroll distance tolerance (sub-pixel events are ignored). */
export const SCROLL_EPSILON_PX = 0.5;

export interface WheelScrollInput {
  readonly deltaY: number;
  readonly scrollTop: number;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
}

export interface WheelScrollDecision {
  readonly unpins: boolean;
  readonly requestsOlder: boolean;
}

/** Wheel gesture: upward delta unpins; continued upward wheel at the top pages older history. */
export function wheelScrollDecision(input: WheelScrollInput): WheelScrollDecision {
  const unpins = input.deltaY < WHEEL_UP_DELTA_PX;
  return {
    unpins,
    requestsOlder: unpins && input.scrollTop <= WHEEL_OLDER_TOP_PX && input.hasOlder && !input.loadingOlder,
  };
}

export interface TouchMoveInput {
  readonly deltaFromStart: number;
  readonly scrollTop: number;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
}

export interface TouchMoveDecision {
  readonly unpins: boolean;
  readonly requestsOlder: boolean;
}

/** Touch drag: a sustained upward drag unpins; pushing past the top pages older history. */
export function touchMoveDecision(input: TouchMoveInput): TouchMoveDecision {
  return {
    unpins: input.deltaFromStart > TOUCH_UNPIN_DELTA_PX,
    requestsOlder:
      input.deltaFromStart > TOUCH_OLDER_DELTA_PX &&
      input.scrollTop <= WHEEL_OLDER_TOP_PX &&
      input.hasOlder &&
      !input.loadingOlder,
  };
}

export interface DetectUserScrollUpInput {
  readonly autoFollow: boolean;
  readonly scrollTop: number;
  readonly metricsScrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/**
 * A scroll position already moved upward before the async scroll event reached
 * React (scrollbar/keyboard/coalesced wheel) must unpin before streaming growth
 * can snap back to bottom.
 */
export function detectUserScrollUpDecision(input: DetectUserScrollUpInput): boolean {
  if (!input.autoFollow) return false;
  const distance = input.scrollHeight - input.scrollTop - input.clientHeight;
  if (input.scrollTop >= input.metricsScrollTop - SCROLL_EPSILON_PX || distance <= SCROLL_EPSILON_PX) {
    return false;
  }
  return true;
}

export function pinnedForDistance(distance: number): boolean {
  return distance <= PIN_THRESHOLD;
}

export function autoFollowForDistance(distance: number): boolean {
  return distance <= AUTO_FOLLOW_THRESHOLD;
}

export interface LayoutSettlingScrollInput {
  readonly layoutSettling: boolean;
  readonly autoFollow: boolean;
  readonly scrollTop: number;
  readonly prevScrollTop: number;
  readonly distance: number;
}

export interface LayoutSettlingScrollDecision {
  /** The layout-settling branch owns this scroll event (no other scroll logic runs). */
  readonly handled: boolean;
  readonly snap: boolean;
}

export function layoutSettlingScrollDecision(input: LayoutSettlingScrollInput): LayoutSettlingScrollDecision {
  const handled =
    input.layoutSettling && input.autoFollow && input.scrollTop >= input.prevScrollTop - SCROLL_EPSILON_PX;
  return { handled, snap: handled && input.distance > JUMP_BOTTOM_TOLERANCE_PX };
}

export interface LayoutGrowthScrollInput {
  readonly autoFollow: boolean;
  readonly scrollTop: number;
  readonly prevScrollTop: number;
  readonly distance: number;
  readonly clientHeight: number;
  readonly prevClientHeight: number;
  readonly scrollHeight: number;
  readonly prevScrollHeight: number;
  readonly prevBoxClientHeight: number;
  readonly prevBoxScrollHeight: number;
}

/** Snap when a following reader's layout/viewport grew (or shrank) under them. */
export function layoutGrowthSnapDecision(input: LayoutGrowthScrollInput): boolean {
  const boxShrankOrGrew =
    input.clientHeight < input.prevBoxClientHeight || input.scrollHeight > input.prevBoxScrollHeight;
  return (
    input.autoFollow &&
    input.distance > AUTO_FOLLOW_THRESHOLD &&
    input.scrollTop >= input.prevScrollTop - SCROLL_EPSILON_PX &&
    (input.clientHeight < input.prevClientHeight ||
      input.scrollHeight > input.prevScrollHeight ||
      boxShrankOrGrew)
  );
}

export interface AutoFollowScrollInput {
  readonly autoFollow: boolean;
  readonly scrollTop: number;
  readonly prevScrollTop: number;
  readonly distance: number;
}

export interface AutoFollowScrollDecision {
  readonly autoFollow: boolean;
  readonly cancelLayoutSettle: boolean;
}

/** Any real upward movement unpins, even inside the auto-follow threshold band. */
export function autoFollowOnScroll(input: AutoFollowScrollInput): AutoFollowScrollDecision {
  if (input.scrollTop < input.prevScrollTop - SCROLL_EPSILON_PX && input.distance > SCROLL_EPSILON_PX) {
    return { autoFollow: false, cancelLayoutSettle: true };
  }
  if (input.distance <= AUTO_FOLLOW_THRESHOLD) {
    return { autoFollow: true, cancelLayoutSettle: false };
  }
  return { autoFollow: input.autoFollow, cancelLayoutSettle: false };
}

export interface ScrollOlderTriggerInput {
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly scrollTop: number;
  readonly isVirtual: boolean;
  readonly hiddenCount: number;
}

/** Near the top, page in older history after local window expansion has caught up. */
export function shouldLoadOlderAtScroll(input: ScrollOlderTriggerInput): boolean {
  return (
    input.hasOlder &&
    !input.loadingOlder &&
    input.scrollTop <= SCROLL_OLDER_TOP_PX &&
    (input.isVirtual || input.hiddenCount === 0)
  );
}

export function shouldShowEarlierAtScroll(input: {
  readonly isVirtual: boolean;
  readonly scrollTop: number;
  readonly hiddenCount: number;
}): boolean {
  return !input.isVirtual && input.scrollTop < SCROLL_OLDER_TOP_PX && input.hiddenCount > 0;
}

export interface JumpSettleInput {
  readonly distance: number;
  readonly settledFrames: number;
  readonly attempts: number;
}

export interface JumpSettleDecision {
  readonly snap: boolean;
  readonly settledFrames: number;
  readonly attempts: number;
  readonly done: boolean;
}

/** One frame of jump-to-latest settlement; bounded by frames and the attempt cap. */
export function jumpSettleStep(input: JumpSettleInput): JumpSettleDecision {
  const attempts = input.attempts + 1;
  const snap = input.distance > JUMP_BOTTOM_TOLERANCE_PX;
  const settledFrames = snap ? 0 : input.settledFrames + 1;
  return {
    snap,
    settledFrames,
    attempts,
    done: settledFrames >= JUMP_SETTLED_FRAMES || attempts >= JUMP_MAX_ATTEMPTS,
  };
}

export function marksRevealOlderAtTop(scrollTop: number): boolean {
  return scrollTop <= TOUCH_UNPIN_DELTA_PX;
}

export function clearsRevealOlderAtTop(scrollTop: number): boolean {
  return scrollTop > 16;
}

/**
 * Reveal a freshly prepended older page at the top when the reader was at the
 * top edge (either when the request started or when the page arrived). A
 * reader who has scrolled away keeps their anchor row instead.
 */
export function shouldRevealOlderAtTop(requested: boolean, scrollTop: number): boolean {
  return requested || marksRevealOlderAtTop(scrollTop);
}

/**
 * Wheel momentum at the top wall while an older page is loading must not clear
 * a pending top reveal; only scrolling toward newer content or away from the
 * top edge does.
 */
export function wheelClearsRevealOlderAtTop(input: {
  readonly deltaY: number;
  readonly scrollTop: number;
}): boolean {
  return input.deltaY > 0 || !marksRevealOlderAtTop(input.scrollTop);
}

/** Touch drags preserve a pending top reveal while pushing upward at the top wall. */
export function touchMoveClearsRevealOlderAtTop(input: {
  readonly deltaFromStart: number;
  readonly scrollTop: number;
}): boolean {
  return input.deltaFromStart < 0 || !marksRevealOlderAtTop(input.scrollTop);
}
