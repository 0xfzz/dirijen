import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { type ComponentProps, type ReactNode, useRef, useState } from 'react';
import { mergeRefs } from '../lib/merge-refs.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';
import { Input } from './ui/input.tsx';

export interface SearchInputProps
  extends Omit<ComponentProps<typeof Input>, 'value' | 'defaultValue' | 'onChange' | 'size'> {
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange: (value: string) => void;
  clearLabel?: string | undefined;
  trailingHint?: ReactNode | undefined;
  wrapperClassName?: string | undefined;
  /** `subtle` sits on white/card surfaces; `control` is framed for tinted `bg-sidebar` rails. */
  surface?: 'subtle' | 'control' | undefined;
  size?: 'xs' | 'sm' | 'default' | undefined;
}

/**
 * Reusable search field built on `Input` + `Button` with a leading search
 * icon, clear action when non-empty, Escape-to-clear, and optional keyboard shortcut hint.
 */
export function SearchInput({
  value: controlledValue,
  defaultValue = '',
  onValueChange,
  clearLabel = 'Clear search',
  trailingHint,
  wrapperClassName,
  className,
  surface = 'subtle',
  size = 'sm',
  type = 'search',
  enterKeyHint = 'search',
  onKeyDown,
  ref: forwardedRef,
  ...props
}: SearchInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const value = controlledValue ?? uncontrolledValue;
  const showHint = value === '' && trailingHint !== undefined;

  const setValue = (next: string): void => {
    if (controlledValue === undefined) setUncontrolledValue(next);
    onValueChange(next);
  };

  return (
    <div data-slot="search-input" className={cn('relative flex items-center', wrapperClassName)}>
      <MagnifyingGlass
        size={14}
        className="pointer-events-none absolute left-2.5 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        ref={mergeRefs(inputRef, forwardedRef)}
        type={type}
        enterKeyHint={enterKeyHint}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (event.key === 'Escape' && value !== '' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            setValue('');
          }
        }}
        size={size}
        className={cn(
          'pl-8 shadow-none focus-visible:border-ring compact:text-ui-sm touch-or-compact:h-9 coarse:h-11 touch-or-compact:text-ui-xl',
          surface === 'control'
            ? 'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover focus-visible:bg-control'
            : 'border-transparent bg-secondary hover:border-control-border/60 hover:bg-secondary/90 focus-visible:bg-control',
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
          onClick={() => {
            setValue('');
            inputRef.current?.focus({ preventScroll: true });
          }}
          className="absolute right-1 size-6 min-h-0 min-w-0 rounded-full text-muted-foreground coarse:before:-inset-2.5 hover:text-foreground"
        >
          <X size={12} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}
