import type { ReactNode } from 'react';
import { CopyButton } from '@/components/copy-button.tsx';
import { cn } from '@/lib/utils.ts';

export interface FactItem {
  label: string;
  value: string;
  mono?: boolean;
  copyable?: boolean;
}

/**
 * Compact horizontal key-value list for metadata inspection.
 * Keeps labels scannable without burning vertical space.
 */
export function FactList({ items, className }: { items: readonly FactItem[]; className?: string }) {
  return (
    <dl
      className={cn(
        'divide-y divide-border/60 rounded-lg border border-border/80 bg-background/50',
        className,
      )}
    >
      {items.map((item) => (
        <div key={item.label} className="flex items-center justify-between gap-3 px-3 py-2">
          <dt className="shrink-0 text-ui-xs text-muted-foreground">{item.label}</dt>
          <dd
            title={item.value}
            className={cn(
              'flex min-w-0 items-center justify-end gap-1.5 text-right text-ui-xs text-foreground',
              item.mono !== false ? 'font-mono' : '',
            )}
          >
            <span className="truncate">{item.value}</span>
            {item.copyable ? (
              <CopyButton text={item.value} label={`Copy ${item.label}`} className="shrink-0" />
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
        <h3 className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
