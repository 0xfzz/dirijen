import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { CopyButton } from './copy-button.tsx';
import { ListFrame } from './list-frame.tsx';

export interface FactItem {
  label: string;
  value: string;
  /** Monospace by default (paths, IDs, model names); pass `false` for prose values. */
  mono?: boolean;
  copyable?: boolean;
  /** Full value for the tooltip when `value` is a shortened reading. */
  hint?: string;
  /**
   * Value written to the clipboard when it differs from the shortened `value`
   * (for example a full path whose display is only the folder name).
   */
  copyValue?: string;
}

/**
 * Compact horizontal key-value list for metadata inspection.
 * Keeps labels scannable without burning vertical space.
 */
export function FactList({
  items,
  className,
  density = 'default',
  variant = 'framed',
}: {
  items: readonly FactItem[];
  className?: string;
  density?: 'default' | 'compact';
  variant?: 'framed' | 'bare';
}) {
  const compact = density === 'compact';
  return (
    <ListFrame as="dl" variant={variant} data-slot="fact-list" className={className}>
      {items.map((item) => (
        <div
          key={item.label}
          className={cn('flex items-center justify-between gap-3', compact ? 'px-2.5 py-1.5' : 'px-3 py-2')}
        >
          <dt className={cn('shrink-0 text-muted-foreground', 'type-caption')}>{item.label}</dt>
          <dd
            title={item.hint ?? item.value}
            className={cn(
              'flex min-w-0 items-center justify-end gap-1.5 text-right tabular-nums text-foreground',
              item.mono !== false ? 'type-identifier' : compact ? 'type-caption' : 'type-body-secondary',
            )}
          >
            <span className="truncate">{item.value}</span>
            {item.copyable ? (
              <CopyButton
                text={item.copyValue ?? item.value}
                label={`Copy ${item.label}`}
                size="2xs"
                iconSize={compact ? 11 : 12}
                className={cn('shrink-0 touch-or-compact:min-h-11', compact && 'text-muted-foreground')}
              />
            ) : null}
          </dd>
        </div>
      ))}
    </ListFrame>
  );
}

/** Titled group inside sidebars and inspectors. */
export function InspectorSection({
  title,
  action,
  children,
  className,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section data-slot="inspector-section" className={cn('space-y-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className={cn('font-medium text-muted-foreground', 'type-caption')}>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
