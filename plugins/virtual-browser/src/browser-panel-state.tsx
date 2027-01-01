import { Button, EmptyState, Input, Spinner } from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, ArrowsClockwise, Browser, WarningCircle } from '@phosphor-icons/react';
import { type FormEvent, useState } from 'react';
import { QuickPickChips } from './browser-stage.tsx';

export type BrowserPanelStateKind = 'empty' | 'loading' | 'error';

export interface BrowserPanelStateProps {
  readonly kind: BrowserPanelStateKind;
  readonly busy: boolean;
  readonly placeholderUrl?: string | undefined;
  readonly picks: readonly string[];
  readonly onQuickPick: (url: string) => void;
  readonly onRetry: () => void;
  readonly onOpenFullPage?: (() => void) | undefined;
}

/** Panel-only states use the FigCraft data-state card; empty state offers a URL input plus quick picks. */
export function BrowserPanelState({
  kind,
  busy,
  placeholderUrl = '',
  picks,
  onQuickPick,
  onRetry,
  onOpenFullPage,
}: BrowserPanelStateProps) {
  const [urlInput, setUrlInput] = useState('');

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const target = urlInput.trim() === '' ? placeholderUrl : urlInput.trim();
    if (target !== '') onQuickPick(target);
  };

  return (
    <div
      data-slot="browser-panel-state"
      data-kind={kind}
      className="flex min-h-0 flex-1 flex-col items-center p-3 pt-12 @[360px]/workbench:pt-21"
    >
      {kind === 'loading' ? (
        <EmptyState
          variant="sheet"
          size="compact"
          iconTile={false}
          className="w-full"
          icon={<Spinner size={20} />}
          title="Loading preview"
          hint="Waiting for the page to respond."
        />
      ) : null}
      {kind === 'error' ? (
        <EmptyState
          variant="sheet"
          size="compact"
          iconTile={false}
          className="w-full"
          icon={<WarningCircle size={20} aria-hidden="true" />}
          title="Preview failed to load"
          hint="Retry to reload the page."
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
          variant="sheet"
          size="compact"
          iconTile={false}
          className="w-full"
          icon={<Browser size={20} aria-hidden="true" />}
          title="No page open"
          hint="Enter a local URL or pick a dev server to preview here."
          action={
            <div className="flex w-full max-w-xs flex-col items-center gap-2.5">
              <form onSubmit={handleSubmit} className="flex w-full items-center gap-1.5">
                <Input
                  type="url"
                  size="sm"
                  aria-label="Preview URL"
                  placeholder={placeholderUrl}
                  value={urlInput}
                  disabled={busy}
                  onChange={(event) => setUrlInput(event.target.value)}
                  className="min-w-0 flex-1 touch-or-compact:h-11"
                />
                <Button type="submit" size="xs" responsiveTouch disabled={busy}>
                  Open
                </Button>
              </form>
              <QuickPickChips picks={picks} onQuickPick={onQuickPick} />
              {onOpenFullPage !== undefined ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  responsiveTouch
                  onClick={onOpenFullPage}
                  className="gap-1 text-muted-foreground hover:text-foreground"
                >
                  <span>Open full page</span>
                  <ArrowSquareOut size={13} aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          }
        />
      ) : null}
    </div>
  );
}
