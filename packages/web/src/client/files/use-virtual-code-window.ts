import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeVirtualWindow,
  FALLBACK_VIEWPORT_HEIGHT_PX,
  LINE_HEIGHT_PX,
  scrollTopForLine,
  WRAPPED_WINDOW_CHUNK,
} from './code-preview-perf.ts';

function readCappedViewportHeight(scroller: HTMLElement): number {
  const rawHeight = scroller.clientHeight || FALLBACK_VIEWPORT_HEIGHT_PX;
  const maxWin = (typeof window !== 'undefined' ? window.innerHeight : rawHeight) || rawHeight;
  return Math.min(rawHeight, maxWin);
}

/**
 * Virtualized line-windowing and wrapped chunk pagination for large code files.
 */
export function useVirtualCodeWindow({
  containerRef,
  lineCount,
  lineHeightPx,
  useVirtual,
  useWrappedChunk,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  lineCount: number;
  lineHeightPx: number;
  useVirtual: boolean;
  useWrappedChunk: boolean;
}) {
  const [wrappedOffset, setWrappedOffset] = useState(0);
  const [scrollMetrics, setScrollMetrics] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: FALLBACK_VIEWPORT_HEIGHT_PX,
  });

  const virtualWindow = useMemo(
    () =>
      useVirtual
        ? computeVirtualWindow({
            totalLines: lineCount,
            scrollTop: scrollMetrics.scrollTop,
            viewportHeight: scrollMetrics.viewportHeight,
            lineHeight: lineHeightPx,
          })
        : null,
    [lineCount, lineHeightPx, scrollMetrics.scrollTop, scrollMetrics.viewportHeight, useVirtual],
  );
  const virtualWindowRef = useRef(virtualWindow);
  virtualWindowRef.current = virtualWindow;

  useEffect(() => {
    const scroller = containerRef.current;
    if (scroller === null || !useVirtual) return;

    const updateHeight = (): void => {
      const nextHeight = Math.max(LINE_HEIGHT_PX, readCappedViewportHeight(scroller));
      setScrollMetrics((prev) =>
        Math.abs(nextHeight - prev.viewportHeight) >= LINE_HEIGHT_PX / 2
          ? { scrollTop: scroller.scrollTop, viewportHeight: nextHeight }
          : prev,
      );
    };
    updateHeight();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [containerRef, useVirtual]);

  const handleScroll = useCallback((): void => {
    if (!useVirtual) return;
    const scroller = containerRef.current;
    if (scroller === null) return;
    const viewportHeight = readCappedViewportHeight(scroller);
    const nextWindow = computeVirtualWindow({
      totalLines: lineCount,
      scrollTop: scroller.scrollTop,
      viewportHeight,
      lineHeight: lineHeightPx,
    });
    const prev = virtualWindowRef.current;
    if (
      prev === null ||
      nextWindow.startIndex !== prev.startIndex ||
      nextWindow.endIndex !== prev.endIndex ||
      nextWindow.topSpacerPx !== prev.topSpacerPx ||
      nextWindow.bottomSpacerPx !== prev.bottomSpacerPx
    ) {
      setScrollMetrics({ scrollTop: scroller.scrollTop, viewportHeight });
    }
  }, [containerRef, lineCount, lineHeightPx, useVirtual]);

  const scrollToLine = useCallback(
    (lineNum: number): void => {
      const scroller = containerRef.current;
      if (scroller === null) return;

      if (useVirtual) {
        const viewportHeight = readCappedViewportHeight(scroller);
        const targetTop = scrollTopForLine(lineNum, {
          totalLines: lineCount,
          viewportHeight,
          lineHeight: lineHeightPx,
        });
        scroller.scrollTop = targetTop;
        setScrollMetrics({ scrollTop: targetTop, viewportHeight });
        return;
      }

      if (useWrappedChunk) {
        const targetChunk = Math.floor((lineNum - 1) / WRAPPED_WINDOW_CHUNK) * WRAPPED_WINDOW_CHUNK;
        setWrappedOffset(targetChunk);
        requestAnimationFrame(() => {
          const row = containerRef.current?.querySelector<HTMLElement>(`[data-line-number="${lineNum}"]`);
          row?.scrollIntoView({ block: 'center', behavior: 'auto' });
        });
        return;
      }

      const row = scroller.querySelector<HTMLElement>(`[data-line-number="${lineNum}"]`);
      row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    [containerRef, lineCount, lineHeightPx, useVirtual, useWrappedChunk],
  );

  const resetScroll = useCallback((): void => {
    setWrappedOffset(0);
    setScrollMetrics((prev) => ({ ...prev, scrollTop: 0 }));
    if (containerRef.current !== null) containerRef.current.scrollTop = 0;
  }, [containerRef]);

  const visibleStart =
    virtualWindow !== null ? virtualWindow.startIndex : useWrappedChunk ? wrappedOffset : 0;
  const visibleEnd =
    virtualWindow !== null
      ? virtualWindow.endIndex
      : useWrappedChunk
        ? Math.min(lineCount, wrappedOffset + WRAPPED_WINDOW_CHUNK)
        : lineCount;

  return {
    virtualWindow,
    wrappedOffset,
    setWrappedOffset,
    visibleStart,
    visibleEnd,
    handleScroll,
    scrollToLine,
    resetScroll,
  };
}
