import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

/** A purpose-built empty state: a title, a hint, and one primary action. */
export function EmptyState({
  icon,
  title,
  hint,
  action,
  size = 'default',
  surface = 'plain',
  className,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
  size?: 'default' | 'compact';
  surface?: 'plain' | 'card';
  className?: string;
}) {
  const isCompact = size === 'compact';
  return (
    <div
      data-slot="empty-state"
      className={cn(
        'mx-auto flex w-full max-w-[var(--chat-content-max-width)] flex-col items-center text-center',
        isCompact ? 'gap-2 px-4 py-6' : 'gap-2.5 px-6 py-10',
        surface === 'card'
          ? 'rounded-xl border border-dashed border-border bg-card/70 text-card-foreground'
          : '',
        className,
      )}
    >
      {icon === undefined ? null : (
        <div
          className={cn(
            'flex items-center justify-center border border-border bg-card text-foreground shadow-card',
            isCompact ? 'size-9 rounded-lg' : 'size-10 rounded-xl',
          )}
        >
          {icon}
        </div>
      )}
      <h2
        className={cn(
          'font-semibold tracking-tight text-foreground',
          isCompact ? 'text-ui-lg' : 'text-ui-xl',
        )}
      >
        {title}
      </h2>
      {hint === undefined ? null : (
        <p
          className={cn(
            'text-ui-sm leading-relaxed text-muted-foreground',
            isCompact ? 'max-w-xs' : 'max-w-md',
          )}
        >
          {hint}
        </p>
      )}
      {action === undefined ? null : <div className="mt-1">{action}</div>}
    </div>
  );
}
