import { Check } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

export interface OptionListItemProps
  extends Omit<ComponentProps<typeof Button>, 'children' | 'label' | 'onClick'> {
  label: string;
  description?: string | undefined;
  descriptionMono?: boolean | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
  /** Leading glyph. `null` reserves the 16px slot so mixed lists keep their labels aligned. */
  icon?: ReactNode | null | undefined;
  trailing?: ReactNode | undefined;
  className?: string | undefined;
}

/**
 * Selectable option row for popovers and inline searchable pickers, built on
 * the shadcn `Button` primitive with consistent active & description layout.
 */
export function OptionListItem({
  label,
  description,
  descriptionMono = false,
  selected = false,
  disabled = false,
  onClick,
  icon,
  trailing,
  className,
  ...props
}: OptionListItemProps) {
  const { role } = props;
  const selectionAria =
    role === 'option'
      ? { 'aria-selected': selected }
      : role === 'menuitemradio' || role === 'radio'
        ? { 'aria-checked': selected }
        : { 'aria-pressed': selected };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-slot="option-list-item"
      disabled={disabled}
      {...selectionAria}
      onClick={onClick}
      {...props}
      className={cn(
        'h-auto min-h-9 w-full select-none items-start justify-start gap-2 rounded-lg px-2.5 py-1.5 text-left font-normal whitespace-normal touch-or-compact:min-h-11 touch-or-compact:py-2',
        // A one-line row centres in its touch height; a two-line row reads from the top.
        description === undefined && 'items-center',
        selected ? 'bg-accent font-medium text-foreground' : 'text-foreground',
        className,
      )}
    >
      {icon === undefined ? null : (
        <span
          aria-hidden="true"
          className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
        >
          {icon}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div title={label} className="truncate touch-or-compact:text-ui-md">
          {label}
        </div>
        {description === undefined ? null : (
          <div
            className={cn(
              'text-muted-foreground',
              descriptionMono ? 'type-identifier' : 'type-caption',
              descriptionMono ? 'truncate' : 'line-clamp-2',
            )}
          >
            {description}
          </div>
        )}
      </div>
      {trailing ??
        (selected ? <Check size={14} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" /> : null)}
    </Button>
  );
}
