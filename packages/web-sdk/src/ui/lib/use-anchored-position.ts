/**
 * Shared anchored-position lifecycle for Popover and Select: shows the content
 * in the popover top layer, recomputes geometry on mount/resize/scroll/content
 * changes through an injected pure geometry function, and tears everything
 * down when closed.
 */

import * as React from 'react';
import type { FloatingGeometry, FloatingGeometryInput, FloatingSize } from './floating-geometry.ts';
import { POPOVER_DEFAULT_WIDTH_PX } from './ui-geometry.ts';

export interface FloatingMeasurement {
  readonly anchor: FloatingGeometryInput['anchor'];
  readonly content: FloatingSize;
  readonly viewport: FloatingGeometryInput['viewport'];
}

export interface UseAnchoredPositionOptions {
  readonly open: boolean;
  readonly anchor: HTMLElement | null;
  readonly contentRef: React.RefObject<HTMLElement | null>;
  readonly initialGeometry: FloatingGeometry;
  readonly computeGeometry: (measurement: FloatingMeasurement) => FloatingGeometry;
  readonly measureContent?: ((content: HTMLElement | null, anchor: HTMLElement) => FloatingSize) | undefined;
  /** Optional value that forces a re-measure while open (e.g. filtered option count). */
  readonly refreshKey?: unknown;
}

function readFloatingViewport(): FloatingGeometryInput['viewport'] {
  const visualViewport = window.visualViewport;
  return {
    top: visualViewport?.offsetTop ?? 0,
    left: visualViewport?.offsetLeft ?? 0,
    width: visualViewport?.width ?? window.innerWidth,
    height: visualViewport?.height ?? window.innerHeight,
  };
}

export function useAnchoredPosition({
  open,
  anchor,
  contentRef,
  initialGeometry,
  computeGeometry,
  measureContent,
  refreshKey,
}: UseAnchoredPositionOptions): FloatingGeometry {
  const [geometry, setGeometry] = React.useState<FloatingGeometry>(initialGeometry);

  React.useLayoutEffect(() => {
    void refreshKey;
    if (!open || anchor === null) return;
    const contentEl = contentRef.current;
    if (contentEl !== null && typeof contentEl.showPopover === 'function') {
      try {
        if (!contentEl.matches(':popover-open')) contentEl.showPopover();
      } catch {
        // Fallback if already open or unsupported.
      }
    }
    const updatePosition = (): void => {
      const rect = anchor.getBoundingClientRect();
      const currentContent = contentRef.current;
      const size = measureContent
        ? measureContent(currentContent, anchor)
        : {
            width: currentContent?.offsetWidth ?? POPOVER_DEFAULT_WIDTH_PX,
            height: currentContent?.offsetHeight ?? 0,
          };
      setGeometry(
        computeGeometry({
          anchor: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
          content: size,
          viewport: readFloatingViewport(),
        }),
      );
    };
    updatePosition();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => updatePosition()) : null;
    if (observer !== null) {
      observer.observe(anchor);
      if (contentEl !== null) observer.observe(contentEl);
    }
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.visualViewport?.addEventListener('resize', updatePosition);
    window.visualViewport?.addEventListener('scroll', updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.visualViewport?.removeEventListener('resize', updatePosition);
      window.visualViewport?.removeEventListener('scroll', updatePosition);
      if (contentEl !== null && typeof contentEl.hidePopover === 'function') {
        try {
          if (contentEl.matches(':popover-open')) contentEl.hidePopover();
        } catch {
          // Ignore teardown errors if already detached.
        }
      }
    };
    // `refreshKey` intentionally triggers a re-measure when list content changes
    // without resizing the content element.
  }, [anchor, computeGeometry, contentRef, measureContent, open, refreshKey]);

  return geometry;
}
