import { Button, EmptyState, ListFrame, Spinner } from '@dirijen/web-sdk/ui';
import {
  ArrowRight,
  ArrowsClockwise,
  Browser,
  Globe,
  TerminalWindow,
  WarningCircle,
} from '@phosphor-icons/react';
import { formatPickDisplay } from './shared.ts';

export type BrowserPanelStateKind = 'empty' | 'loading' | 'error';

export interface BrowserPanelStateProps {
  readonly kind: BrowserPanelStateKind;
  readonly busy: boolean;
  readonly picks: readonly string[];
  readonly picksLabel: string;
  readonly errorMessage?: string | null | undefined;
  readonly onQuickPick: (url: string) => void;
  readonly onRetry: () => void;
}

/**
 * Quiet watermark states rendered directly below the pinned panel address bar.
 * Empty state lists deduplicated quick picks in a flat `ListFrame` instead of a floating card.
 */
export function BrowserPanelState({
  kind,
  busy,
  picks,
  picksLabel,
  errorMessage,
  onQuickPick,
  onRetry,
}: BrowserPanelStateProps) {
  return (
    <div
      data-slot="browser-panel-state"
      data-kind={kind}
      className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-8"
    >
      {kind === 'loading' ? (
        <EmptyState
          variant="watermark"
          icon={<Spinner size={22} />}
          title="Opening preview…"
          hint="Waiting for the page to respond."
        />
      ) : null}
      {kind === 'error' ? (
        <EmptyState
          variant="watermark"
          icon={<WarningCircle size={24} aria-hidden="true" />}
          title="Could not load page"
          hint={
            errorMessage !== undefined && errorMessage !== null && errorMessage.trim() !== ''
              ? errorMessage
              : 'Check the address above and try again.'
          }
          action={
            <Button
              type="button"
              variant="outline"
              size="xs"
              responsiveTouch
              disabled={busy}
              onClick={onRetry}
            >
              <ArrowsClockwise size={13} aria-hidden="true" />
              Retry
            </Button>
          }
        />
      ) : null}
      {kind === 'empty' ? (
        <EmptyState
          variant="watermark"
          className="max-w-sm"
          icon={<Browser size={26} aria-hidden="true" />}
          title="Preview a page"
          hint="Enter a URL above or pick a site below."
        >
          {picks.length === 0 ? null : (
            <div className="mx-auto mt-1 w-full max-w-xs space-y-1.5 text-left">
              <p className="type-caption px-1 font-medium text-muted-foreground">{picksLabel}</p>
              <ListFrame as="ul" variant="framed">
                {picks.map((url) => {
                  const pick = formatPickDisplay(url);
                  return (
                    <li key={url}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        title={url}
                        onClick={() => onQuickPick(url)}
                        className="group h-auto min-h-9 w-full justify-start gap-2.5 rounded-none px-3 py-2 text-left font-normal touch-or-compact:min-h-11"
                      >
                        {pick.isLocal ? (
                          <TerminalWindow
                            size={14}
                            aria-hidden="true"
                            className="shrink-0 text-muted-foreground"
                          />
                        ) : (
                          <Globe size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate type-control text-foreground">{pick.label}</span>
                          {pick.detail === null ? null : (
                            <span className="block truncate type-caption text-muted-foreground">
                              {pick.detail}
                            </span>
                          )}
                        </span>
                        <ArrowRight
                          size={13}
                          aria-hidden="true"
                          className="shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground"
                        />
                      </Button>
                    </li>
                  );
                })}
              </ListFrame>
            </div>
          )}
        </EmptyState>
      ) : null}
    </div>
  );
}
