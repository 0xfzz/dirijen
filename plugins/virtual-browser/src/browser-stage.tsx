import { Badge, ChoiceChipGroup, EmptyState, MediaStage, Spinner, StatusBadge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Browser } from '@phosphor-icons/react';
import type { CSSProperties, KeyboardEventHandler, PointerEventHandler, RefObject } from 'react';
import type { BrowserStatus, BrowserViewport, VirtualBrowserSettings } from './shared.ts';

const QUICK_PICKS = ['http://localhost:5173/', 'http://localhost:8080/'] as const;
const BROWSER_DOTS = [0, 1, 2] as const;
const PAGE_CHROME_PX = 36;
const PANEL_CHROME_PX = 32;

export function quickPicksFor(settings: Required<VirtualBrowserSettings>): string[] {
  const candidates = [settings.defaultUrl, ...QUICK_PICKS, `http://127.0.0.1:${settings.hostPort}/`];
  return [...new Set(candidates.filter((candidate) => candidate.trim() !== ''))];
}

export function QuickPickChips({
  picks,
  onQuickPick,
}: {
  readonly picks: readonly string[];
  readonly onQuickPick: (url: string) => void;
}) {
  return (
    <ChoiceChipGroup
      tone="outline"
      density="compact"
      aria-label="Quick browser picks"
      selectedId=""
      onSelect={onQuickPick}
      className="justify-center"
      items={picks.map((quickPick) => ({
        id: quickPick,
        label: quickPick.replace(/^https?:\/\//, '').replace(/\/$/, ''),
      }))}
    />
  );
}

export interface BrowserStageProps {
  readonly variant: 'page' | 'panel';
  readonly settings: Required<VirtualBrowserSettings>;
  readonly running: boolean;
  readonly busy: boolean;
  readonly frameSrc: string | null;
  readonly status: BrowserStatus | null;
  readonly viewport: BrowserViewport;
  readonly history: readonly string[];
  readonly annotationOpen: boolean;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly imageRef: RefObject<HTMLImageElement | null>;
  readonly onPointerDown: PointerEventHandler<HTMLDivElement>;
  readonly onPointerMove: PointerEventHandler<HTMLDivElement>;
  readonly onPointerUp: PointerEventHandler<HTMLDivElement>;
  readonly onPointerCancel: PointerEventHandler<HTMLDivElement>;
  readonly onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  readonly onQuickPick: (url: string) => void;
  /** Phone panel: the page alone, edge to edge, with no drawn window around it. */
  readonly bare?: boolean;
}

/** Window chrome: the three-dot row and the live URL pill, as drawn in the FigCraft browser frames. */
function BrowserWindowChrome({
  compact,
  url,
  badge,
}: {
  readonly compact: boolean;
  readonly url: string;
  readonly badge: string | null;
}) {
  return (
    <div
      data-slot="browser-window-chrome"
      className={cn(
        'flex shrink-0 items-center gap-2 border-b border-border-subtle bg-surface-subtle px-3',
        compact ? 'h-8' : 'h-9',
      )}
    >
      <span aria-hidden="true" className="flex shrink-0 items-center gap-1.5">
        {BROWSER_DOTS.map((dot) => (
          <span key={dot} className="size-2 rounded-full bg-border" />
        ))}
      </span>
      <span className="type-caption min-w-0 flex-1 truncate rounded-md border border-border-subtle bg-background px-2 py-0.5 text-center text-muted-foreground">
        {url}
      </span>
      {badge === null ? null : (
        <StatusBadge tone="success" size="sm" className="shrink-0">
          {badge}
        </StatusBadge>
      )}
    </div>
  );
}

/** Covers the frame while Chromium navigates, with the design's progress bar, pill and URL copy. */
function NavigatingOverlay({ url, viewport }: { readonly url: string; readonly viewport: BrowserViewport }) {
  return (
    <div
      role="status"
      className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/95 px-6 text-center"
    >
      <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 w-1/2 animate-pulse bg-info" />
      <p className="type-label flex items-center gap-2 text-foreground">
        <Spinner size={16} />
        Navigating to page…
      </p>
      <Badge variant="info-subtle" size="sm">
        {`Navigating · ${viewport.width} × ${viewport.height}`}
      </Badge>
      <p className="type-caption max-w-full truncate text-muted-foreground">{`Loading ${url}`}</p>
      <p className="type-caption text-muted-foreground">Waiting for the page response…</p>
    </div>
  );
}

export function BrowserStage({
  variant,
  settings,
  running,
  busy,
  frameSrc,
  status,
  viewport,
  history,
  annotationOpen,
  viewportRef,
  imageRef,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onQuickPick,
  bare = false,
}: BrowserStageProps) {
  const isPanel = variant === 'panel';
  const showWindow = running;
  const navigating = running && status?.loading === true;
  const chromePx = bare ? 0 : isPanel ? PANEL_CHROME_PX : PAGE_CHROME_PX;

  return (
    <MediaStage
      ref={viewportRef}
      tabIndex={running ? 0 : -1}
      role="application"
      aria-label="Virtual browser viewport. Click the page to interact; keystrokes go to the page."
      data-slot="virtual-browser-viewport"
      data-running={running ? 'true' : 'false'}
      className={cn(
        'virtual-browser-viewport outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/30',
        running ? 'touch-none' : 'overflow-auto',
        isPanel && !bare && 'p-3',
        bare && running && 'items-start',
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {showWindow ? (
        <div
          data-slot="browser-window"
          className={cn(
            'virtual-browser-window flex max-h-full min-h-0 max-w-full flex-col overflow-hidden bg-background',
            bare ? 'w-full' : 'h-full rounded-xl border border-border shadow-elev-2',
          )}
          style={
            {
              '--virtual-browser-aspect': `${viewport.width} / ${viewport.height + chromePx}`,
            } as CSSProperties
          }
        >
          {bare ? null : (
            <BrowserWindowChrome
              compact={isPanel}
              url={status?.url ?? ''}
              badge={isPanel ? null : `Live · ${viewport.width} × ${viewport.height}`}
            />
          )}
          <div className="relative min-h-0 flex-1">
            {frameSrc === null ? null : (
              <img
                ref={imageRef}
                src={frameSrc}
                alt={
                  status?.title !== undefined && status.title !== ''
                    ? `Virtual browser showing ${status.title}`
                    : 'Virtual browser viewport'
                }
                draggable={false}
                className={cn(
                  'absolute inset-0 h-full w-full cursor-pointer object-contain',
                  annotationOpen ? 'pointer-events-none' : '',
                )}
              />
            )}
            {navigating ? <NavigatingOverlay url={status?.url ?? ''} viewport={viewport} /> : null}
          </div>
        </div>
      ) : (
        <EmptyState
          className="my-auto max-w-lg px-5 py-6 @min-[480px]/workbench:px-7 @min-[480px]/workbench:py-8"
          icon={<Browser size={24} aria-hidden="true" />}
          title={busy ? 'Starting Chromium…' : 'No browser running'}
          hint={
            busy
              ? 'Launching headless Chromium on the Dirijen host.'
              : 'Open any page on this host, including localhost dev servers. Chromium starts on demand and stops when idle.'
          }
          action={
            busy ? (
              <Spinner size={20} tone="muted" />
            ) : (
              <QuickPickChips
                picks={history.length > 0 ? history.slice(0, 5) : quickPicksFor(settings)}
                onQuickPick={onQuickPick}
              />
            )
          }
        />
      )}
    </MediaStage>
  );
}
