/**
 * Shared Tailwind utility tokens for native-feeling form controls so text inputs,
 * textareas, dropdown triggers, and choice boxes share identical surface depth,
 * hover, focus, invalid, and disabled polish.
 */
export const FIELD_CONTROL_SURFACE =
  'rounded-lg border border-control-border bg-control text-foreground transition-[color,background-color,border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover hover:bg-control-hover focus-visible:border-ring focus-visible:bg-control-hover focus-visible:ring-[3px] focus-visible:ring-ring/20 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 disabled:cursor-not-allowed disabled:bg-muted/50 disabled:opacity-55';

/** Shared segmented-track tokens for `TabsList variant="solid"` and `SegmentedControl`. */
export const SEGMENTED_TRACK =
  'rounded-lg bg-muted/75 p-0.5 dark:bg-background/70 dark:ring-1 dark:ring-border-subtle';

/** Shared active-thumb fill for segmented tabs/controls. */
export const SEGMENTED_THUMB_ACTIVE =
  'bg-control text-foreground shadow-elev-1 dark:bg-secondary dark:ring-1 dark:ring-border';

export const CHOICE_CONTROL_SURFACE =
  'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover';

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
