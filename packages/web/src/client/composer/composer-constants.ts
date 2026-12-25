/** Shared composer sizing constants (overlay height clamp and textarea growth bands). */
export const COMPOSER_TEXTAREA_MAX_HEIGHT_PX = 192;
export const COMPOSER_TEXTAREA_MIN_HEIGHT_PX = 24;
export const COMPOSER_SHORT_LANDSCAPE_MAX_HEIGHT_PX = 96;
export const COMPOSER_SHORT_LANDSCAPE_VIEWPORT_MAX_HEIGHT_PX = 500;
export const COMPOSER_OVERLAY_HEADER_ALLOWANCE_PX = 56;
export const COMPOSER_OVERLAY_VIEWPORT_GAP_PX = 8;
export const COMPOSER_OVERLAY_MIN_HEIGHT_PX = 120;
export const COMPOSER_OVERLAY_MAX_HEIGHT_PX = 352;

/** Clamp an overlay's max height to the space available above the composer anchor. */
export function overlayMaxHeightForAnchor(anchorTop: number): number {
  const available = Math.floor(
    anchorTop - COMPOSER_OVERLAY_HEADER_ALLOWANCE_PX - COMPOSER_OVERLAY_VIEWPORT_GAP_PX,
  );
  return Math.max(COMPOSER_OVERLAY_MIN_HEIGHT_PX, Math.min(COMPOSER_OVERLAY_MAX_HEIGHT_PX, available));
}
