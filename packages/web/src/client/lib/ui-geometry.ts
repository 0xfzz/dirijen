/**
 * Shared client geometry fallbacks. Named here so virtual transcript, code
 * windowing, and split-pane surfaces agree when a scroller has no measured
 * height or the caller has not supplied explicit split defaults.
 */

/** Viewport height used before a scroll container reports its real size. */
export const FALLBACK_VIEWPORT_HEIGHT_PX = 600;

/** Default primary pane percentage for `ResizableSplitPane`. */
export const SPLIT_PANE_DEFAULT_PRIMARY_PCT = 32;

/** Minimum primary pane percentage for `ResizableSplitPane`. */
export const SPLIT_PANE_MIN_PRIMARY_PCT = 20;

/** Maximum primary pane percentage for `ResizableSplitPane`. */
export const SPLIT_PANE_MAX_PRIMARY_PCT = 55;

/** Minimum secondary pane percentage for `ResizableSplitPane`. */
export const SPLIT_PANE_MIN_SECONDARY_PCT = 35;
