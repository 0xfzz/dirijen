import { type RefObject, useEffect, useRef } from 'react';

/**
 * Subscribe to window `pointerup` and `pointercancel` to finalize pointer drags
 * even when the pointer is released outside the originating element.
 */
export function usePointerDragEnd(onEnd: () => void, enabled = true): void {
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  useEffect(() => {
    if (!enabled) return;
    const finish = (): void => {
      onEndRef.current();
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [enabled]);
}

/**
 * Re-run floating selection anchor measurement whenever the scroll container
 * scrolls or the window resizes while `active` is true.
 */
export function useFloatingSelectionAnchor(
  scrollRef: RefObject<HTMLElement | null>,
  remeasure: () => void,
  active = true,
): void {
  const remeasureRef = useRef(remeasure);
  remeasureRef.current = remeasure;

  useEffect(() => {
    if (!active) return;
    const handleUpdate = (): void => {
      remeasureRef.current();
    };
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', handleUpdate, { passive: true });
    window.addEventListener('resize', handleUpdate);
    return () => {
      scroller?.removeEventListener('scroll', handleUpdate);
      window.removeEventListener('resize', handleUpdate);
    };
  }, [active, scrollRef]);
}
