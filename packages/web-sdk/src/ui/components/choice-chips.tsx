import { Check } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';

export interface ChoiceChipItem {
  id: string;
  label: string;
  title?: string | undefined;
  badge?: string | undefined;
  icon?: ReactNode | undefined;
}

export interface ChoiceChipGroupProps {
  items: readonly ChoiceChipItem[];
  selectedId: string;
  onSelect: (id: string) => void;
  'aria-label': string;
  disabled?: boolean | undefined;
  showCheckWhenSelected?: boolean | undefined;
  /** `touch` is FigCraft's "M Chip": a 36px pill for coarse-pointer filter rows. */
  density?: 'default' | 'compact' | 'touch' | undefined;
  tone?: 'default' | 'neutral' | 'outline' | undefined;
  className?: string | undefined;
}

/**
 * Interactive chip group built on `Button` + `Badge`, shared across harness
 * selection and recent folder quick-picks.
 *
 * Active chips use one monochrome language: the `selected` button variant for
 * `outline` tone, the primary fill otherwise. Badges stay `outline` in both
 * states so a count such as `T1` remains legible on an inactive chip.
 */
export function ChoiceChipGroup({
  items,
  selectedId,
  onSelect,
  'aria-label': ariaLabel,
  disabled = false,
  showCheckWhenSelected = false,
  density = 'default',
  tone = 'default',
  className,
}: ChoiceChipGroupProps) {
  const outlineTone = tone === 'outline';
  return (
    <fieldset
      data-slot="choice-chip-group"
      className={cn('flex min-w-0 w-full flex-wrap items-center gap-1.5 border-0 p-0', className)}
    >
      <legend className="sr-only">{ariaLabel}</legend>
      {items.map((item) => {
        const active = item.id === selectedId;
        return (
          <Button
            key={item.id}
            type="button"
            variant={active ? (outlineTone ? 'selected' : 'default') : 'ghost'}
            size={density === 'compact' ? 'xs' : density === 'touch' ? 'default' : 'sm'}
            shape="pill"
            disabled={disabled}
            aria-pressed={active}
            title={item.title}
            onClick={() => onSelect(item.id)}
            className={cn(
              'min-w-0 max-w-full shadow-none transition-[color,background-color,border-color,transform] coarse:before:-inset-y-1.5',
              outlineTone ? (active ? '' : 'border border-border') : 'border border-transparent',
              density === 'compact'
                ? 'min-h-0 gap-1 px-2.5 py-0.5 coarse:h-11 type-control-compact'
                : density === 'touch'
                  ? 'min-h-0 gap-1.5 px-4 py-1 coarse:h-11 type-control'
                  : 'min-h-0 gap-1.5 px-3 py-1 coarse:h-11 type-control',
              active
                ? ''
                : outlineTone
                  ? 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                  : tone === 'neutral'
                    ? 'bg-transparent text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
                    : 'bg-secondary/75 text-muted-foreground hover:bg-secondary hover:text-foreground',
            )}
          >
            {showCheckWhenSelected && active ? (
              <Check size={12} className="shrink-0" aria-hidden="true" />
            ) : item.icon !== undefined ? (
              <span aria-hidden="true" className="shrink-0 opacity-75">
                {item.icon}
              </span>
            ) : null}
            <span className="min-w-0 truncate">{item.label}</span>
            {item.badge === undefined ? null : (
              <Badge
                variant="outline"
                size="sm"
                className={cn(
                  active &&
                    (outlineTone
                      ? 'border-foreground/40 text-foreground'
                      : 'border-primary-foreground/30 text-primary-foreground'),
                )}
              >
                {item.badge}
              </Badge>
            )}
          </Button>
        );
      })}
    </fieldset>
  );
}
