import { cva } from 'class-variance-authority';

/**
 * Shared visual variants for inline and bar reference/delegation chips.
 * Uses Dirijen's neutral surface ladder and OKLab semantic tokens instead of
 * ad-hoc raw palette colors.
 */
export const referenceChipVariants = cva('inline-flex items-center rounded-md border transition-colors', {
  variants: {
    tone: {
      neutral: 'border-border bg-secondary/75 text-foreground hover:bg-secondary',
      agent: 'border-border bg-secondary/85 text-foreground hover:border-ring/40 hover:bg-secondary',
      info: 'border-info-border bg-info-soft text-foreground hover:bg-info-border/35',
      warning: 'border-warning-border bg-warning-soft text-foreground hover:bg-warning-soft/85',
    },
    layout: {
      inline: 'max-w-60 gap-1 py-0.5 pr-1.5 pl-2 align-baseline text-ui-xs leading-tight',
      bar: 'max-w-full gap-1.5 px-2 py-1 text-ui-xs',
    },
  },
  defaultVariants: {
    tone: 'neutral',
    layout: 'bar',
  },
});
