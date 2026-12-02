import { Check } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { cn } from '@/lib/utils.ts';

export interface OptionListItemProps {
  label: string;
  description?: string | undefined;
  descriptionMono?: boolean | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  onClick: () => void;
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
  trailing,
  className,
}: OptionListItemProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'h-auto w-full items-start justify-start gap-2 rounded-md px-2 py-1.5 text-left font-normal whitespace-normal',
        selected ? 'bg-accent/70 font-medium text-foreground' : 'text-foreground',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm">{label}</div>
        {description === undefined ? null : (
          <div
            className={cn(
              'text-ui-2xs font-normal text-muted-foreground',
              descriptionMono ? 'truncate font-mono' : 'line-clamp-2',
            )}
          >
            {description}
          </div>
        )}
      </div>
      {trailing ??
        (selected ? (
          <Check size={14} weight="bold" className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
        ) : null)}
    </Button>
  );
}
