/**
 * How mentions are drawn: one soft neutral chip while composing. In a sent message
 * they use the `mention` and `mention-chip` variants of `Button`. The icon says
 * what kind of thing it is; nothing is boxed inside the box.
 */
import { cva } from 'class-variance-authority';

const QUIET = 'border-transparent bg-muted text-foreground hover:bg-muted/80';

/** Composer chips: the token inside the prompt and the tray above it. */
export const referenceChipVariants = cva('inline-flex items-center rounded-md border transition-colors', {
  variants: {
    tone: {
      neutral: QUIET,
      agent: QUIET,
      info: QUIET,
      // Kept for references that need attention.
      warning: 'border-warning-border bg-warning-soft text-foreground hover:bg-warning-soft/85',
      error: 'border-destructive-border bg-destructive-soft text-destructive hover:bg-destructive-soft/85',
    },
    layout: {
      inline: 'h-6 max-w-60 gap-1.5 px-1.5 align-baseline text-ui-sm font-normal',
      bar: 'max-w-full gap-1.5 px-2 py-1 text-ui-sm',
    },
  },
  defaultVariants: {
    tone: 'neutral',
    layout: 'bar',
  },
});

/** Centres a mention's icon on its line, so the text alone sets the baseline. */
export const MENTION_ICON_CLASS = 'flex shrink-0 self-center';
