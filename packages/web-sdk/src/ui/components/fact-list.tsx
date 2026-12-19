import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { CopyButton } from './copy-button.tsx';

export interface FactItem {
  label: string;
  value: string;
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
}: {
  items: readonly FactItem[];
  className?: string;
  density?: 'default' | 'compact';
}) {
  const compact = density === 'compact';
  return (
    <dl
      className={cn(
        'divide-y',
        compact
          ? 'divide-border/50 rounded-lg border border-border/50 bg-card/35'
          : 'divide-border/60 rounded-xl bg-card',
        className,
      )}
    >
      {items.map((item) => (
        <div
          key={item.label}
          className={cn('flex items-center justify-between gap-3', compact ? 'px-2.5 py-1.5' : 'px-3 py-2')}
        >
          <dt className={cn('shrink-0 text-muted-foreground', compact ? 'text-ui-2xs' : 'text-ui-xs')}>
            {item.label}
          </dt>
          <dd
            title={item.hint ?? item.value}
            className={cn(
              'flex min-w-0 items-center justify-end gap-1.5 text-right text-foreground',
              compact ? 'text-ui-xs' : 'text-ui-sm',
              item.mono !== false ? 'font-mono' : '',
            )}
          >
            <span className="truncate">{item.value}</span>
            {item.copyable ? (
              <CopyButton
                text={item.copyValue ?? item.value}
                label={`Copy ${item.label}`}
                iconSize={compact ? 11 : 12}
                className={cn(
                  'shrink-0',
                  compact &&
                    'h-5 min-h-0 px-1 text-muted-foreground/80 touch-or-compact:h-auto touch-or-compact:min-h-9 touch-or-compact:px-1.5',
                )}
              />
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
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
    <section className={cn('space-y-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-ui-xs font-medium text-muted-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
