import { type RefCallback, useCallback, useEffect, useState } from 'react';
import { containerIsWide, DEFAULT_CONTAINER_SPLIT_MIN_WIDTH } from './hook-policy.ts';

/**
 * Observes a panel container's width and flips to split mode once it meets `minWidth`.
 * Uses a callback ref so containers that mount conditionally after an empty state still attach.
 */
export function useContainerSplit(minWidth = DEFAULT_CONTAINER_SPLIT_MIN_WIDTH): {
  ref: RefCallback<HTMLElement>;
  wide: boolean;
} {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(false);

  const ref = useCallback<RefCallback<HTMLElement>>((node) => {
    setElement(node);
  }, []);

  useEffect(() => {
    if (element === null || typeof ResizeObserver === 'undefined') return;
    const update = (): void => {
      setWide(containerIsWide(element.clientWidth, minWidth));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, minWidth]);

  return { ref, wide };
}
