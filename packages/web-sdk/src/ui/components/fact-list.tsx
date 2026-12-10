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
export function FactList({ items, className }: { items: readonly FactItem[]; className?: string }) {
  return (
    <dl className={cn('divide-y divide-border/60 rounded-xl bg-card', className)}>
      {items.map((item) => (
        <div key={item.label} className="flex items-center justify-between gap-3 px-3 py-2">
          <dt className="shrink-0 text-ui-xs text-muted-foreground">{item.label}</dt>
          <dd
            title={item.hint ?? item.value}
            className={cn(
              'flex min-w-0 items-center justify-end gap-1.5 text-right text-ui-sm text-foreground',
              item.mono !== false ? 'font-mono' : '',
            )}
          >
            <span className="truncate">{item.value}</span>
            {item.copyable ? (
              <CopyButton
                text={item.copyValue ?? item.value}
                label={`Copy ${item.label}`}
                className="shrink-0"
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
