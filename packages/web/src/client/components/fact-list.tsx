import { Check, Copy } from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import { cn } from '@/lib/utils.ts';
import { copyToClipboard } from '../lib/format.ts';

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
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  const copy = (item: FactItem): void => {
    void copyToClipboard(item.value).then((ok) => {
      if (!ok) return;
      setCopiedLabel(item.label);
      setTimeout(() => setCopiedLabel((cur) => (cur === item.label ? null : cur)), 1500);
    });
  };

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
              <button
                type="button"
                aria-label={`Copy ${item.label}`}
                onClick={() => copy(item)}
                className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {copiedLabel === item.label ? (
                  <Check size={12} aria-hidden="true" className="text-status-success" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
              </button>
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
