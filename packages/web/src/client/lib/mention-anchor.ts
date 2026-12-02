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

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : maxWidth + margin * 2;
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;

  const usableWidth = Math.min(maxWidth, Math.max(Math.min(200, maxWidth), viewportWidth - margin * 2));
  const left = Math.max(margin, Math.min(rect.left, Math.max(margin, viewportWidth - usableWidth - margin)));
  const below = rect.bottom + gap;
  const top = below + height > viewportHeight ? Math.max(margin, rect.top - height) : below;
  return { top, left };
}
