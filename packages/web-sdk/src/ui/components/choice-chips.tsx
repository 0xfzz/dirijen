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
  density?: 'default' | 'compact' | undefined;
  className?: string | undefined;
}

/**
 * Interactive chip group built on `Button` + `Badge`, shared across harness
 * selection and recent folder quick-picks.
 */
export function ChoiceChipGroup({
  items,
  selectedId,
  onSelect,
  'aria-label': ariaLabel,
  disabled = false,
  showCheckWhenSelected = false,
  density = 'default',
  className,
}: ChoiceChipGroupProps) {
  return (
    <fieldset
      data-slot="choice-chip-group"
      className={cn('flex flex-wrap items-center gap-1.5 border-0 p-0', className)}
      aria-label={ariaLabel}
    >
      {items.map((item) => {
        const active = item.id === selectedId;
        return (
          <Button
            key={item.id}
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            aria-pressed={active}
            title={item.title}
            onClick={() => onSelect(item.id)}
            className={cn(
              'max-w-full shadow-none transition-[color,background-color,border-color,box-shadow,transform]',
              density === 'compact'
                ? 'h-6 min-h-0 gap-1 rounded-md px-2 py-0.5 text-ui-2xs font-normal'
                : 'h-7.5 min-h-0 gap-1.5 rounded-lg px-2.5 py-1 text-ui-sm font-medium touch-or-compact:h-8',
              active
                ? 'border-ring bg-accent text-accent-foreground shadow-xs hover:bg-accent active:translate-y-0 active:bg-accent active:shadow-xs'
                : 'border-button-border bg-button text-muted-foreground shadow-button hover:border-button-border-hover hover:bg-button-hover hover:text-foreground',
            )}
          >
            {showCheckWhenSelected && active ? (
              <Check size={12} weight="bold" className="shrink-0" aria-hidden="true" />
            ) : item.icon !== undefined ? (
              <span className="shrink-0 opacity-75">{item.icon}</span>
            ) : null}
            <span className="truncate">{item.label}</span>
            {item.badge === undefined ? null : (
              <Badge variant="secondary" size="sm" className="text-[10px]">
                {item.badge}
              </Badge>
            )}
          </Button>
        );
      })}
    </fieldset>
  );
}
