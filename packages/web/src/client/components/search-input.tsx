import { MagnifyingGlass, X } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { cn } from '@/lib/utils.ts';

export interface SearchInputProps extends Omit<ComponentProps<typeof Input>, 'value' | 'onChange'> {
  value: string;
  onValueChange: (value: string) => void;
  clearLabel?: string | undefined;
  trailingHint?: ReactNode | undefined;
  wrapperClassName?: string | undefined;
}

/**
 * Reusable search field built on `Input` + `Button` with a leading search
 * icon, clear action when non-empty, and optional keyboard shortcut hint.
 */
export function SearchInput({
  value,
  onValueChange,
  clearLabel = 'Clear search',
  trailingHint,
  wrapperClassName,
  className,
  ...props
}: SearchInputProps) {
  const showHint = value === '' && trailingHint !== undefined;

  return (
    <div data-slot="search-input" className={cn('relative flex items-center', wrapperClassName)}>
      <MagnifyingGlass
        size={13}
        className="pointer-events-none absolute left-2.5 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn(
          'h-8 pl-8 compact:text-ui-sm touch-or-compact:text-base',
          value !== '' || showHint ? 'pr-9' : 'pr-3',
          className,
        )}
        {...props}
      />
      {showHint ? (
        <div className="pointer-events-none absolute right-2 flex items-center">{trailingHint}</div>
      ) : value !== '' ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={() => onValueChange('')}
          className="absolute right-1 size-6 min-h-0 min-w-0 text-muted-foreground hover:text-foreground"
        >
          <X size={12} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
