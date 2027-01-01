import { Button } from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, CircleNotch, WarningCircle } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

export type PanelStateKind = 'empty' | 'loading' | 'error';

export interface PanelStateCardProps {
  readonly kind: PanelStateKind;
  /** Glyph for the empty state; loading and error use their own. */
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly onRetry?: (() => void) | undefined;
  /** Optional action in place of the default Retry (e.g. a link to another view). */
  readonly action?: ReactNode;
}

/**
 * Shared empty / loading / error card for inspector bodies. Keeps every panel's
 * non-happy path on one visual rhythm (card, glyph, title, one line of copy).
 */
export function PanelStateCard({ kind, icon, title, description, onRetry, action }: PanelStateCardProps) {
  const isLoading = kind === 'loading';
  const isError = kind === 'error';
  return (
    <div
      data-ui="panel-state"
      data-state={kind}
      role={isLoading ? 'status' : undefined}
      aria-live={isError ? 'assertive' : undefined}
      className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card p-5 text-center"
    >
      {isLoading ? (
        <CircleNotch size={20} className="animate-spin text-muted-foreground" aria-hidden="true" />
      ) : isError ? (
        <WarningCircle size={20} className="text-foreground" aria-hidden="true" />
      ) : (
        <span className="text-foreground" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-ui-md font-semibold text-foreground">{title}</p>
        <p className="mx-auto max-w-56 text-ui-xs text-muted-foreground">{description}</p>
      </div>
      {action !== undefined ? (
        action
      ) : isError && onRetry !== undefined ? (
        <Button type="button" variant="outline" size="xs" onClick={onRetry} className="gap-1.5">
          <ArrowsClockwise size={12} aria-hidden="true" />
          <span>Retry</span>
        </Button>
      ) : null}
    </div>
  );
}
