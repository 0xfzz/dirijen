/**
 * Central UI geometry constants shared by Dialog/Sheet and Popover/Select.
 *
 * Tailwind utility classes must stay literal in source so the Tailwind scanner
 * emits them; the numeric constants exist for pure geometry math and parity
 * tests against those literal class names.
 */

export const DIALOG_SIZES = ['sm', 'default', 'wide', 'card', 'pane'] as const;
export type DialogSize = (typeof DIALOG_SIZES)[number];

/** Dialog width and viewport height caps in px. */
export const DIALOG_SIZE_GEOMETRY = {
  sm: { width: 420, maxHeight: 560 },
  default: { width: 560, maxHeight: 640 },
  wide: { width: 780, maxHeight: 720 },
  card: { width: 376, maxHeight: 640 },
  pane: { width: 488, maxHeight: 640 },
} as const satisfies Record<DialogSize, { readonly width: number; readonly maxHeight: number }>;

/** Literal Tailwind classes for each dialog size (kept in sync with `DIALOG_SIZE_GEOMETRY`). */
export const DIALOG_SIZE_CLASSES = {
  sm: 'w-[min(420px,calc(100vw-32px))] max-h-[min(560px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl',
  default:
    'w-[min(560px,calc(100vw-32px))] max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl',
  wide: 'w-[min(780px,calc(100vw-32px))] max-h-[min(720px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl',
  // FigCraft Dialog Shell card widths: 376px form cards, 488px pane template picker.
  card: 'w-[min(376px,calc(100vw-32px))] max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl',
  pane: 'w-[min(488px,calc(100vw-32px))] max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl',
} as const satisfies Record<DialogSize, string>;

export const SHEET_SIDE_WIDTH_PX = { left: 320, right: 640 } as const;
export const SHEET_RESPONSIVE_MAX_HEIGHT_PX = 640;
export const MODAL_VIEWPORT_GAP_PX = 32;

export const FLOATING_MARGIN_PX = 8;
export const FLOATING_MIN_WIDTH_PX = 128;
export const FLOATING_MIN_HEIGHT_PX = 96;

export const POPOVER_SIDE_OFFSET_PX = 6;
export const POPOVER_DEFAULT_WIDTH_PX = 240;
export const POPOVER_INITIAL_GEOMETRY = {
  top: 0,
  left: 0,
  minWidth: 0,
  maxWidth: 480,
  maxHeight: 480,
} as const;

export const SELECT_SIDE_OFFSET_PX = 4;
export const SELECT_MAX_WIDTH_PX = 480;
export const SELECT_MAX_HEIGHT_PX = 264;
export const SELECT_FALLBACK_HEIGHT_PX = 200;
export const SELECT_INITIAL_GEOMETRY = {
  top: 0,
  left: 0,
  minWidth: 128,
  maxWidth: 360,
  maxHeight: 264,
} as const;

/**
 * The one definition of bottom-sheet geometry and the form-child flex guard,
 * shared by `Dialog` and `Sheet`. Keep the class strings literal: Tailwind scans
 * source text, so interpolated arbitrary values would not be generated.
 *
 * On iOS a top-layer dialog is laid out against the screen while `100dvh` stops
 * above the floating bottom bar, so the offset is the larger of that chrome gap
 * and `100% - visualViewport.bottom` (the soft keyboard). WebKit resolves
 * `flex-basis: 0%` inside an auto-height `<dialog>` to zero, so a direct `<form>`
 * child must be `flex-auto` or its body/footer collapse to nothing.
 */
export const BOTTOM_SHEET_SURFACE = {
  formGuard: '[&>form]:flex-auto',
  bottomOffset:
    'max(calc(100%-100dvh),calc(100%-var(--app-viewport-top,0px)-var(--app-viewport-height,100dvh)))',
  maxHeight: 'calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))',
  bottom:
    'bottom-[max(calc(100%-100dvh),calc(100%-var(--app-viewport-top,0px)-var(--app-viewport-height,100dvh)))] max-h-[calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))]',
  compact:
    'touch-or-compact:bottom-[max(calc(100%-100dvh),calc(100%-var(--app-viewport-top,0px)-var(--app-viewport-height,100dvh)))] touch-or-compact:max-h-[calc(var(--app-viewport-height,100dvh)-max(0.75rem,env(safe-area-inset-top)))]',
} as const;

/** Shared bottom-sheet modal geometry applied by Dialog and Sheet on compact viewports. */
export const MODAL_SHEET_COMPACT = `touch-or-compact:top-auto ${BOTTOM_SHEET_SURFACE.compact} touch-or-compact:left-0 touch-or-compact:right-0 touch-or-compact:m-0 touch-or-compact:max-w-none touch-or-compact:rounded-t-xl touch-or-compact:rounded-b-none`;

/** Literal Tailwind classes for each Sheet side (kept in sync with the geometry constants above). */
export const SHEET_SIDE_CLASSES = {
  bottom: `top-auto ${BOTTOM_SHEET_SURFACE.bottom} left-0 right-0 m-0 w-full max-w-none rounded-t-xl rounded-b-none border-t border-border`,
  responsive: `m-auto w-full max-w-lg max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl border border-border touch-or-compact:top-auto ${BOTTOM_SHEET_SURFACE.compact} touch-or-compact:left-0 touch-or-compact:right-0 touch-or-compact:m-0 touch-or-compact:max-w-none touch-or-compact:rounded-t-xl touch-or-compact:rounded-b-none touch-or-compact:border-x-0 touch-or-compact:border-b-0`,
  right:
    'top-(--app-viewport-top,0px) bottom-auto right-0 left-auto m-0 h-(--app-viewport-height,100dvh) max-h-none w-[min(640px,100vw)] touch-or-compact:w-full max-w-none rounded-none border-l border-border pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] shadow-elev-panel',
  left: 'top-(--app-viewport-top,0px) bottom-auto left-0 right-auto m-0 h-(--app-viewport-height,100dvh) max-h-none w-[min(320px,86vw)] max-w-none rounded-none border-r border-border pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] shadow-elev-3',
} as const;
