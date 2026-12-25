/**
 * Pure viewport-clamped floating geometry shared by Popover and Select.
 *
 * Both components anchor a portal layer to a trigger, flip above when there is
 * more room, and clamp the layer inside the visual viewport. Per-component
 * limits (side offset, width/height caps, fallback height, tie-breaking) are
 * explicit inputs so behavior stays identical while the math has one owner.
 */

import { FLOATING_MARGIN_PX, FLOATING_MIN_HEIGHT_PX, FLOATING_MIN_WIDTH_PX } from './ui-geometry.ts';

export interface FloatingRect {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface FloatingSize {
  readonly width: number;
  readonly height: number;
}

export interface FloatingViewport {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface FloatingGeometryInput {
  readonly anchor: FloatingRect;
  readonly content: FloatingSize;
  readonly viewport: FloatingViewport;
  readonly align: 'start' | 'end';
  readonly side?: 'auto' | 'top' | 'bottom' | undefined;
  readonly sideOffset: number;
  readonly margin?: number | undefined;
  readonly minWidth?: number | undefined;
  readonly maxWidth?: number | undefined;
  readonly maxHeight?: number | undefined;
  readonly minHeight?: number | undefined;
  readonly defaultHeight?: number | undefined;
  /** Whether equal above/below room opens above (Popover) or below (Select). */
  readonly preferAboveOnTie?: boolean | undefined;
  /** Whether the available height is also clamped to the viewport (Popover). */
  readonly constrainHeightToViewport?: boolean | undefined;
}

export interface FloatingGeometry {
  readonly top: number;
  readonly left: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
}

export function computeFloatingGeometry(input: FloatingGeometryInput): FloatingGeometry {
  const margin = input.margin ?? FLOATING_MARGIN_PX;
  const minHeight = input.minHeight ?? FLOATING_MIN_HEIGHT_PX;
  const maxWidthCap = input.maxWidth ?? Number.POSITIVE_INFINITY;
  const maxHeightCap = input.maxHeight ?? Number.POSITIVE_INFINITY;
  const viewportMaxWidth = input.viewport.width - margin * 2;
  const maxWidth = Math.max(FLOATING_MIN_WIDTH_PX, Math.min(maxWidthCap, viewportMaxWidth));
  const minWidth = Math.min(maxWidth, Math.max(0, input.minWidth ?? 0));
  const effectiveWidth = Math.min(maxWidth, Math.max(minWidth, input.content.width));

  const rawLeft = input.align === 'end' ? input.anchor.right - effectiveWidth : input.anchor.left;
  const maxLeft = Math.max(
    input.viewport.left + margin,
    input.viewport.left + input.viewport.width - effectiveWidth - margin,
  );
  const left = Math.max(input.viewport.left + margin, Math.min(rawLeft, maxLeft));

  const viewportBottom = input.viewport.top + input.viewport.height;
  const roomBelow = viewportBottom - input.anchor.bottom - input.sideOffset - margin;
  const roomAbove = input.anchor.top - input.viewport.top - input.sideOffset - margin;
  const measuredHeight = input.content.height > 0 ? input.content.height : (input.defaultHeight ?? 0);
  const side = input.side ?? 'auto';
  const preferAboveOnTie = input.preferAboveOnTie ?? true;
  const openAbove =
    side === 'top' ||
    (side !== 'bottom' &&
      measuredHeight > roomBelow &&
      (preferAboveOnTie ? roomAbove >= roomBelow : roomAbove > roomBelow));
  const availableRoom = openAbove ? roomAbove : roomBelow;
  const viewportMaxHeight = Math.max(minHeight, input.viewport.height - margin * 2);
  const constrainedRoom =
    input.constrainHeightToViewport === false ? availableRoom : Math.min(viewportMaxHeight, availableRoom);
  const maxHeight = Math.max(minHeight, Math.min(maxHeightCap, constrainedRoom));
  const effectiveHeight = Math.min(measuredHeight, maxHeight);
  const rawTop = openAbove
    ? input.anchor.top - input.sideOffset - effectiveHeight
    : input.anchor.bottom + input.sideOffset;
  const maxTop = Math.max(input.viewport.top + margin, viewportBottom - effectiveHeight - margin);
  const top = Math.max(input.viewport.top + margin, Math.min(rawTop, maxTop));

  return { top, left, minWidth, maxWidth, maxHeight };
}
