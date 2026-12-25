import { type TouchEvent as ReactTouchEvent, useCallback, useRef } from 'react';
import { resolvePaneSwipeIntent, type SwipeDirection, type SwipeSample } from './pane-swipe-intent.ts';

const BODY_IGNORED_SELECTOR =
  'pre, code, table, [data-scrollable-x], [data-no-swipe], input, textarea, select, [role="separator"], [role="slider"], [contenteditable="true"], [contenteditable=""]';

const BAR_IGNORED_SELECTOR =
  '[data-scrollable-x], [data-no-swipe], input, textarea, select, [role="separator"], [role="slider"], [contenteditable="true"], [contenteditable=""]';

export type PaneSwipeVariant = 'bar' | 'body';

export interface UsePaneSwipeOptions {
  readonly enabled: boolean;
  readonly variant: PaneSwipeVariant;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly onSwipe: (direction: SwipeDirection, variant: PaneSwipeVariant) => void;
  /** Injectable clock for deterministic gesture timing tests. */
  readonly now?: (() => number) | undefined;
}

export interface PaneSwipeTouchHandlers {
  readonly onPointerDownCapture: () => void;
  readonly onTouchStart: (event: ReactTouchEvent<HTMLElement>) => void;
  readonly onTouchMove: (event: ReactTouchEvent<HTMLElement>) => void;
  readonly onTouchEnd: (event: ReactTouchEvent<HTMLElement>) => void;
  readonly onTouchCancel: () => void;
  readonly onClickCapture: (event: { preventDefault: () => void; stopPropagation: () => void }) => void;
}

interface ActiveSwipeGesture {
  readonly samples: SwipeSample[];
  axis: 'none' | 'horizontal' | 'vertical';
}

function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false;
  const sel = window.getSelection();
  return sel !== null && !sel.isCollapsed && sel.toString().length > 0;
}

function hasHorizontalScrollableAncestor(target: HTMLElement, boundary: HTMLElement): boolean {
  let cursor: HTMLElement | null = target;
  while (cursor !== null) {
    if (cursor.scrollWidth > cursor.clientWidth + 2) {
      const overflowX = window.getComputedStyle(cursor).overflowX;
      if (overflowX === 'auto' || overflowX === 'scroll') {
        return true;
      }
    }
    if (cursor === boundary) break;
    cursor = cursor.parentElement;
  }
  return false;
}

function shouldIgnoreSwipeStart(
  target: EventTarget | null,
  boundary: HTMLElement,
  variant: PaneSwipeVariant,
): boolean {
  if (!(target instanceof Element)) return false;
  const selector = variant === 'bar' ? BAR_IGNORED_SELECTOR : BODY_IGNORED_SELECTOR;
  if (target.closest(selector) !== null) return true;
  const element = target instanceof HTMLElement ? target : target.parentElement;
  if (variant === 'body' && element !== null && hasHorizontalScrollableAncestor(element, boundary)) {
    return true;
  }
  return false;
}

/**
 * Guarded mobile touch-swipe hook with axis lock, target filtering, edge guards,
 * multi-finger cancellation, and zero per-frame React state updates during drags.
 */
export function usePaneSwipe({
  enabled,
  variant,
  canPrev,
  canNext,
  onSwipe,
  now,
}: UsePaneSwipeOptions): PaneSwipeTouchHandlers {
  const gestureRef = useRef<ActiveSwipeGesture | null>(null);
  const suppressNextClickAtRef = useRef<number>(0);
  const nowRef = useRef<() => number>(now ?? Date.now);
  nowRef.current = now ?? Date.now;

  const onTouchCancel = useCallback(() => {
    gestureRef.current = null;
  }, []);

  const onPointerDownCapture = useCallback(() => {
    suppressNextClickAtRef.current = 0;
  }, []);

  const onClickCapture = useCallback((event: { preventDefault: () => void; stopPropagation: () => void }) => {
    if (nowRef.current() - suppressNextClickAtRef.current < 250) {
      suppressNextClickAtRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);

  const onTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      gestureRef.current = null;
      if (!enabled || event.touches.length !== 1) return;
      if (hasActiveTextSelection()) return;
      if (shouldIgnoreSwipeStart(event.target, event.currentTarget, variant)) return;

      const touch = event.touches[0];
      if (!touch) return;
      gestureRef.current = {
        samples: [{ x: touch.clientX, y: touch.clientY, time: nowRef.current() }],
        axis: 'none',
      };
    },
    [enabled, variant],
  );

  const onTouchMove = useCallback((event: ReactTouchEvent<HTMLElement>) => {
    const gesture = gestureRef.current;
    if (gesture === null) return;
    if (event.touches.length !== 1 || hasActiveTextSelection()) {
      gestureRef.current = null;
      return;
    }
    const touch = event.touches[0];
    const first = gesture.samples[0];
    if (!touch || !first) return;

    const dx = touch.clientX - first.x;
    const dy = touch.clientY - first.y;
    if (gesture.axis === 'none' && Math.hypot(dx, dy) >= 10) {
      if (Math.abs(dx) < Math.abs(dy) * 1.2) {
        // Vertical scroll detected: abort immediately so subsequent touchmove calls short-circuit.
        gestureRef.current = null;
        return;
      }
      gesture.axis = 'horizontal';
    }

    // Keep bounded recent samples to avoid unbounded growth on very long drags.
    if (gesture.samples.length < 48) {
      gesture.samples.push({ x: touch.clientX, y: touch.clientY, time: nowRef.current() });
    } else {
      gesture.samples[gesture.samples.length - 1] = {
        x: touch.clientX,
        y: touch.clientY,
        time: nowRef.current(),
      };
    }
  }, []);

  const onTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      gestureRef.current = null;
      if (!enabled || gesture === null) return;
      if (event.touches.length > 0 || hasActiveTextSelection()) return;

      const touch = event.changedTouches[0];
      if (!touch) return;

      const samples: SwipeSample[] = [
        ...gesture.samples,
        { x: touch.clientX, y: touch.clientY, time: nowRef.current() },
      ];
      const rect = event.currentTarget.getBoundingClientRect();
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : rect.width;

      const direction = resolvePaneSwipeIntent(samples, {
        containerWidth: rect.width,
        viewportWidth,
        edgeGuardPx: variant === 'bar' ? 8 : 24,
        minDistancePx: variant === 'bar' ? 36 : 72,
        minDistanceRatio: variant === 'bar' ? 0.14 : 0.22,
        minVelocityDistancePx: variant === 'bar' ? 28 : 40,
        canPrev,
        canNext,
      });

      if (direction !== null) {
        suppressNextClickAtRef.current = nowRef.current();
        onSwipe(direction, variant);
      }
    },
    [canNext, canPrev, enabled, onSwipe, variant],
  );

  return {
    onPointerDownCapture,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onClickCapture,
  };
}
