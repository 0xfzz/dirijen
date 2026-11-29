import { PlugsConnected } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils.ts';

/** A purpose-built empty state: a framed icon, a title, a hint, and one primary action. */
export function EmptyState({
  icon,
  title,
  hint,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mx-auto flex w-full max-w-[var(--chat-content-max-width)] flex-col items-center gap-3 px-6 py-12 text-center',
        className,
      )}
    >
      <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-muted/40 text-muted-foreground">
        {icon ?? <PlugsConnected size={22} aria-hidden="true" />}
      </div>
      <h2 className="text-ui-2xl font-semibold tracking-tight text-foreground">{title}</h2>
      {hint === undefined ? null : (
        <p className="max-w-md text-ui-md leading-relaxed text-muted-foreground">{hint}</p>
      )}
      {action === undefined ? null : <div className="mt-1">{action}</div>}
    </div>
  );
}
