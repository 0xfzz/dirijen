import type { ReactNode } from 'react';
import { PlugsConnected } from '@phosphor-icons/react';

/** A purpose-built empty state: an icon, a title, a hint and one action. */
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[var(--chat-content-max-width)] flex-col items-center gap-3 px-6 py-12 text-center">
      <div className="text-muted-foreground">{icon ?? <PlugsConnected size={28} aria-hidden="true" />}</div>
      <h2 className="text-ui-2xl font-semibold text-foreground">{title}</h2>
      {hint === undefined ? null : (
        <p className="max-w-md text-ui-md text-muted-foreground">{hint}</p>
      )}
      {action === undefined ? null : <div className="mt-1">{action}</div>}
    </div>
  );
}
