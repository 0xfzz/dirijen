import { useRef, useState } from 'react';
import { SEGMENTED_TRACK } from '../lib/control-classes.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  title?: string | undefined;
  disabled?: boolean | undefined;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value?: T | undefined;
  defaultValue?: T | undefined;
  onValueChange: (value: T) => void;
  disabled?: boolean | undefined;
  'aria-label'?: string | undefined;
  fullWidth?: boolean | undefined;
  size?: 'xs' | 'sm' | undefined;
  className?: string | undefined;
}

const SEGMENTED_NAV_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End']);

function segmentedNavIndex(key: string, currentIndex: number, length: number): number | null {
  if (!SEGMENTED_NAV_KEYS.has(key) || length === 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  const forward = key === 'ArrowRight' || key === 'ArrowDown';
  if (currentIndex === -1) return forward ? 0 : length - 1;
  return (currentIndex + (forward ? 1 : -1) + length) % length;
}

function segmentedTabStop(active: boolean, hasMatch: boolean, index: number, itemDisabled: boolean): boolean {
  if (active) return true;
  if (hasMatch) return false;
  return index === 0 && !itemDisabled;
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
  value: controlledValue,
  defaultValue,
  onValueChange,
  disabled = false,
  'aria-label': ariaLabel,
  fullWidth = false,
  size = 'xs',
  className,
}: SegmentedControlProps<T>) {
  const groupRef = useRef<HTMLDivElement>(null);
  const [uncontrolledValue, setUncontrolledValue] = useState<T | undefined>(
    defaultValue ?? options[0]?.value,
  );
  const value = controlledValue ?? uncontrolledValue;
  const hasMatch = options.some((option) => option.value === value && !option.disabled);

  const selectValue = (next: T): void => {
    if (controlledValue === undefined) setUncontrolledValue(next);
    onValueChange(next);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = options.findIndex((option) => option.value === value);
    const nextIndex = segmentedNavIndex(event.key, currentIndex, options.length);
    if (nextIndex === null || disabled) return;
    const nextOption = options[nextIndex];
    if (nextOption === undefined || nextOption.disabled) return;
    event.preventDefault();
    selectValue(nextOption.value);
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
        fullWidth ? 'grid grid-cols-(--segmented-cols) gap-1' : 'inline-flex flex-nowrap items-center gap-1',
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
        const itemDisabled = disabled || option.disabled === true;
        const tabStop = segmentedTabStop(active, hasMatch, index, itemDisabled);
        const typeClass = size === 'xs' ? 'type-control-compact font-normal' : 'type-control';
        const heightClass = size === 'xs' ? 'h-6.5 coarse:h-11 py-0' : 'h-8 coarse:h-11 py-1';
        const paddingClass = fullWidth
          ? size === 'xs'
            ? 'px-1.5'
            : 'px-2'
          : size === 'xs'
            ? 'px-2.5'
            : 'px-3';
        const widthClass = fullWidth ? 'w-full' : '';
        const stateClass = active
          ? // Mirrors SEGMENTED_THUMB_ACTIVE; kept literal because require-static-classes cannot trace imported tokens on Button.
            'bg-control text-foreground shadow-elev-1 dark:bg-secondary dark:ring-1 dark:ring-border hover:bg-control dark:hover:bg-secondary'
          : 'text-muted-foreground hover:bg-transparent hover:text-foreground';
        return (
          <Button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={itemDisabled}
            tabIndex={tabStop ? 0 : -1}
            variant="ghost"
            size="xs"
            title={option.title ?? option.label}
            onClick={() => selectValue(option.value)}
            className={cn(
              'min-h-0 min-w-0 rounded-lg transition-[color,background-color,box-shadow] coarse:min-w-11',
              typeClass,
              heightClass,
              paddingClass,
              widthClass,
              stateClass,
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
