/**
 * Shared Tailwind utility tokens for native-feeling form controls so text inputs,
 * textareas, dropdown triggers, and choice boxes share identical surface depth,
 * hover, focus, invalid, and disabled polish.
 */
export const FIELD_CONTROL_SURFACE =
  'rounded-lg border border-control-border bg-control text-foreground transition-[color,background-color,border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) hover:border-control-border-hover hover:bg-control-hover focus-visible:border-2 focus-visible:border-ring aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-60 read-only:cursor-default read-only:text-muted-foreground read-only:hover:border-control-border';

/** Shared segmented-track tokens for `TabsList variant="solid"` and `SegmentedControl`. */
export const SEGMENTED_TRACK =
  'rounded-lg bg-surface-subtle px-1 py-0.75 ring-1 ring-inset ring-border dark:bg-background/70 dark:ring-1 dark:ring-border-subtle';

/** Shared active-thumb fill for segmented tabs/controls. */
export const SEGMENTED_THUMB_ACTIVE =
  'bg-control text-foreground shadow-elev-1 dark:bg-secondary dark:ring-1 dark:ring-border';

export const CHOICE_CONTROL_SURFACE =
  'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover';

// Geometry constants live in `ui-geometry.ts`; re-exported here for the
// existing control-token imports and formal checks.
export { BOTTOM_SHEET_SURFACE } from './ui-geometry.ts';
