import { type RefObject, useEffect, useState } from 'react';

/**
 * `true` while the element has content past its right edge, so fades and arrows
 * appear only when there is something to scroll to. `contentKey` re-measures
 * after the children change.
 */
export function useHorizontalOverflow(ref: RefObject<HTMLElement | null>, contentKey: string): boolean {
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    void contentKey;
    const element = ref.current;
    if (element === null) return;
    const update = (): void => {
      setOverflowing(element.scrollWidth - element.scrollLeft > element.clientWidth + 1);
    };
    update();
    element.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (observer === null) window.addEventListener('resize', update);
    else observer.observe(element);
    return () => {
      element.removeEventListener('scroll', update);
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [contentKey, ref]);
  return overflowing;
}
