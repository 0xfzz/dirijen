import { useRef } from 'react';
import { SEGMENTED_TRACK } from '../lib/control-classes.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  title?: string | undefined;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onValueChange: (value: T) => void;
  'aria-label'?: string | undefined;
  fullWidth?: boolean | undefined;
  size?: 'xs' | 'sm' | undefined;
  className?: string | undefined;
}

/**
 * Compact segmented pill toggle built on the shadcn `Button` primitive
 * with WAI-ARIA radiogroup arrow-key navigation.
 *
 * Replaces ad-hoc button strips across the sidebar filters, log level/source
 * filters, and resume folder scope selector.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  'aria-label': ariaLabel,
  fullWidth = false,
  size = 'xs',
  className,
}: SegmentedControlProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);
  const hasMatch = options.some((option) => option.value === value);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowDown' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    if (options.length === 0) return;

    const currentIndex = options.findIndex((option) => option.value === value);
    let nextIndex = 0;
    if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % options.length;
    } else {
      nextIndex =
        currentIndex === -1 ? options.length - 1 : (currentIndex - 1 + options.length) % options.length;
    }

    const nextOption = options[nextIndex];
    if (nextOption === undefined) return;
    event.preventDefault();
    onValueChange(nextOption.value);
    const radios = groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
    radios?.[nextIndex]?.focus();
  };

  return (
    <div
      ref={groupRef}
      data-slot="segmented-control"
      role="radiogroup"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        SEGMENTED_TRACK,
        fullWidth ? 'grid grid-cols-(--segmented-cols) gap-1' : 'inline-flex flex-wrap items-center gap-0.5',
        className,
      )}
      style={
        fullWidth
          ? ({ '--segmented-cols': `repeat(${options.length}, minmax(0, 1fr))` } as React.CSSProperties)
          : undefined
      }
    >
      {options.map((option, index) => {
        const active = option.value === value;
        const tabStop = active || (!hasMatch && index === 0);
        return (
          <Button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={tabStop ? 0 : -1}
            variant="ghost"
            size="xs"
            title={option.title}
            onClick={() => onValueChange(option.value)}
            className={cn(
              'min-h-0 min-w-0 rounded-md transition-[color,background-color,box-shadow]',
              size === 'xs' ? 'type-control-compact' : 'type-control',
              size === 'xs' ? 'h-7 coarse:h-9 py-0.5' : 'h-8 coarse:h-10 py-1',
              size === 'xs' ? (fullWidth ? 'px-1.5' : 'px-2.5') : fullWidth ? 'px-2' : 'px-3',
              fullWidth ? 'w-full' : '',
              active
                ? 'bg-control text-foreground shadow-elev-1 dark:bg-secondary dark:ring-1 dark:ring-border hover:bg-control dark:hover:bg-secondary'
                : 'text-muted-foreground hover:bg-transparent hover:text-foreground',
            )}
          >
            {/* Long labels (file names, branch names) must ellipsize, never spill past the pill. */}
            <span className="min-w-0 truncate">{option.label}</span>
          </Button>
        );
      })}
    </div>
  );
}
