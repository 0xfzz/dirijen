import { type RefObject, useEffect, useState } from 'react';

/**
 * Mirrors the named `@container/thread` compact breakpoint in JS for content
 * that portals outside the container DOM (popovers). CSS container queries
 * still own trigger/layout hiding; this only decides whether portaled bodies
 * should include their compact-only sections.
 */
export const THREAD_COMPACT_BREAKPOINT = 480;

export function useThreadCompact(
  ref: RefObject<HTMLElement | null>,
  threshold = THREAD_COMPACT_BREAKPOINT,
): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const root = ref.current;
    if (root === null) return;
    const container = root.closest<HTMLElement>('[data-thread-container]') ?? root.parentElement ?? root;
    const update = (): void => {
      const width = container.getBoundingClientRect().width || container.clientWidth;
      if (width > 0) setCompact(width < threshold);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(update);
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [ref, threshold]);
  return compact;
}
