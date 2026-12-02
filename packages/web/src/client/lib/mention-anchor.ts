/**
 * Shared floating-anchor positioning for inline selection and mention pills.
 */

export interface FloatingAnchor {
  readonly top: number;
  readonly left: number;
}

export interface ClampAnchorOptions {
  readonly maxWidth?: number;
  readonly height?: number;
  readonly margin?: number;
  readonly gap?: number;
}

/**
 * Clamp a floating pill's fixed viewport coordinates below `rect`, flipping above
 * when vertical space runs out so it stays visible on narrow phones and laptops.
 */
export function clampFloatingAnchor(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'left'>,
  options: ClampAnchorOptions = {},
): FloatingAnchor {
  const margin = options.margin ?? 12;
  const gap = options.gap ?? 8;
  const maxWidth = options.maxWidth ?? 280;
  const height = options.height ?? 48;

  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const vpLeft = vv?.offsetLeft ?? 0;
  const vpTop = vv?.offsetTop ?? 0;
  const viewportWidth =
    vv?.width ?? (typeof window !== 'undefined' ? window.innerWidth : maxWidth + margin * 2);
  const viewportHeight = vv?.height ?? (typeof window !== 'undefined' ? window.innerHeight : 800);

  const usableWidth = Math.min(maxWidth, Math.max(Math.min(200, maxWidth), viewportWidth - margin * 2));
  const minLeft = vpLeft + margin;
  const maxLeft = Math.max(minLeft, vpLeft + viewportWidth - usableWidth - margin);
  const left = Math.max(minLeft, Math.min(rect.left, maxLeft));

  const minTop = vpTop + margin;
  const maxTop = vpTop + viewportHeight - margin;
  const below = rect.bottom + gap;
  const top =
    below + height > maxTop ? Math.max(minTop, Math.min(rect.top - height - gap, maxTop - height)) : below;
  return { top, left };
}
