import { type RefCallback, useCallback, useEffect, useState } from 'react';

/**
 * Observes a panel container's width and flips to split mode once it meets `minWidth`.
 * Uses a callback ref so containers that mount conditionally after an empty state still attach.
 */
export function useContainerSplit(minWidth = 560): {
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
      setWide(element.clientWidth >= minWidth);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, minWidth]);

  return { ref, wide };
}
