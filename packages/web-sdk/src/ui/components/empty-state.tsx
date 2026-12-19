import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';
import { Kbd } from './ui/kbd.tsx';

export type EmptyStateVariant = 'default' | 'list' | 'watermark' | 'sheet';

export interface EmptyStateShortcut {
  readonly label: string;
  readonly keys: readonly string[];
}

/**
 * A purpose-built empty state: a title, a hint, and one primary action.
 *
 * Variants keep absence-of-content quiet instead of promoting it to a card:
 * - `list` for narrow source lists (naked icon, small left-aligned copy)
 * - `watermark` for recessed split-pane detail surfaces (spare glyph, keycaps)
 * - `sheet` for file pedestals and first-run setup (hairline framed)
 * - `default` for page-level zeros (proportional 14px title, plain surface)
 *
 * The legacy `size`/`surface` props stay accepted so existing plugins keep
 * compiling; an explicit `surface="card"` still renders a card, but no host
 * surface should ask for one anymore.
 */
export function EmptyState({
  icon,
  title,
  hint,
  action,
  size = 'default',
  surface = 'plain',
  variant = 'default',
  titleMono = false,
  shortcuts,
  children,
  className,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
  size?: 'default' | 'compact';
  surface?: 'plain' | 'card';
  variant?: EmptyStateVariant;
  titleMono?: boolean | undefined;
  shortcuts?: readonly EmptyStateShortcut[] | undefined;
  children?: ReactNode;
  className?: string;
}) {
  const isCompact = size === 'compact';
  const isList = variant === 'list';
  const isWatermark = variant === 'watermark';
  const isSheet = variant === 'sheet';

  const iconNode =
    icon === undefined ? null : (
      <div
        aria-hidden="true"
        className={cn(
          'flex shrink-0 items-center justify-center',
          isWatermark && 'text-muted-foreground/30 [&_svg]:size-7',
          isList && 'text-muted-foreground/70 [&_svg]:size-4',
          isSheet && 'size-11 rounded-xl border border-border bg-muted/20 text-foreground [&_svg]:size-6',
          variant === 'default' &&
            'size-10 rounded-xl border border-border bg-muted/20 text-muted-foreground',
        )}
      >
        {icon}
      </div>
    );

  const titleNode =
    isList || isWatermark ? (
      <p
        className={cn(
          'font-medium',
          isList ? 'text-ui-sm text-foreground' : 'text-ui-sm text-muted-foreground',
        )}
      >
        {title}
      </p>
    ) : (
      <h2
        className={cn(
          'font-semibold tracking-tight text-foreground',
          isSheet ? 'text-ui-sm font-medium' : 'text-ui-md',
          titleMono && 'font-mono',
        )}
      >
        {title}
      </h2>
    );

  return (
    <div
      data-slot="empty-state"
      data-variant={variant}
      className={cn(
        'mx-auto flex w-full max-w-(--chat-content-max-width) flex-col',
        isList ? 'items-start px-2.5 py-4 text-left' : 'items-center text-center',
        isWatermark && 'gap-2 px-6 py-6',
        isSheet && 'max-w-md gap-2.5 rounded-xl border border-border bg-muted/15 px-6 py-8',
        variant === 'default' && (isCompact ? 'gap-2 px-4 py-6' : 'gap-2.5 px-6 py-10'),
        surface === 'card' && !isSheet && 'rounded-xl bg-card text-card-foreground',
        className,
      )}
    >
      {iconNode}
      {titleNode}
      {hint === undefined ? null : (
        <p
          className={cn(
            'leading-relaxed text-muted-foreground',
            isList || isWatermark ? 'text-ui-xs' : 'text-ui-sm',
            isList ? 'max-w-xs' : isCompact && variant === 'default' ? 'max-w-xs' : 'max-w-md',
          )}
        >
          {hint}
        </p>
      )}
      {action === undefined ? null : <div className="mt-1.5">{action}</div>}
      {shortcuts === undefined || shortcuts.length === 0 || !isWatermark ? null : (
        <div className="mt-3 w-full max-w-xs space-y-1.5 max-compact:hidden">
          {shortcuts.map((shortcut) => (
            <div key={shortcut.label} className="flex items-center justify-between gap-3">
              <span className="text-ui-xs text-muted-foreground">{shortcut.label}</span>
              <span className="flex shrink-0 items-center gap-1">
                {shortcut.keys.map((key) => (
                  <Kbd key={key}>{key}</Kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
      {children === undefined ? null : <div className="mt-3 w-full">{children}</div>}
    </div>
  );
}
