import { MagnifyingGlass, X } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';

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
        size={14}
        weight="duotone"
        className="pointer-events-none absolute left-2.5 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cn(
          'h-8 border-transparent bg-secondary pl-8 shadow-none hover:border-control-border/60 hover:bg-secondary/90 focus-visible:border-ring focus-visible:bg-control compact:text-ui-sm coarse:h-11 touch-or-compact:text-ui-xl',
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
          className="absolute right-1 size-6 min-h-0 min-w-0 rounded-full text-muted-foreground coarse:before:-inset-2.5 hover:text-foreground"
        >
          <X size={12} weight="duotone" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
