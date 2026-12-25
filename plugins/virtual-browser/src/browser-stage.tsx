import { ChoiceChipGroup, EmptyState, MediaFrame, MediaStage } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Browser, SpinnerGap } from '@phosphor-icons/react';
import type { KeyboardEventHandler, PointerEventHandler, RefObject } from 'react';
import type { BrowserStatus, VirtualBrowserSettings } from './shared.ts';

const QUICK_PICKS = ['http://localhost:5173/', 'http://localhost:8080/'] as const;

function quickPicksFor(settings: Required<VirtualBrowserSettings>): string[] {
  const candidates = [settings.defaultUrl, ...QUICK_PICKS, `http://127.0.0.1:${settings.hostPort}/`];
  return [...new Set(candidates.filter((candidate) => candidate.trim() !== ''))];
}

export interface BrowserStageProps {
  readonly settings: Required<VirtualBrowserSettings>;
  readonly running: boolean;
  readonly busy: boolean;
  readonly frameSrc: string | null;
  readonly status: BrowserStatus | null;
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
}

export function BrowserStage({
  settings,
  running,
  busy,
  frameSrc,
  status,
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
}: BrowserStageProps) {
  const showFrame = running && frameSrc !== null;
  const hint = showFrame ? (
    <>
      <span className="touch-or-compact:hidden">Click to interact · type for the page · wheel scrolls</span>
      <span className="hidden touch-or-compact:inline">Tap to interact · type for the page</span>
    </>
  ) : undefined;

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
      )}
      hint={hint}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {status?.loading === true && running ? (
        <div className="absolute inset-x-0 top-0 z-10 h-0.5 animate-pulse bg-primary" aria-hidden="true" />
      ) : null}

      {showFrame ? (
        <MediaFrame>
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
              'max-h-full max-w-full cursor-pointer',
              annotationOpen ? 'pointer-events-none' : '',
            )}
          />
        </MediaFrame>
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
              <SpinnerGap size={20} aria-hidden="true" className="animate-spin text-muted-foreground" />
            ) : (
              <ChoiceChipGroup
                tone="outline"
                density="compact"
                aria-label="Quick browser picks"
                selectedId=""
                onSelect={onQuickPick}
                className="justify-center"
                items={(history.length > 0 ? history.slice(0, 5) : quickPicksFor(settings)).map(
                  (quickPick) => ({
                    id: quickPick,
                    label: quickPick.replace(/^https?:\/\//, '').replace(/\/$/, ''),
                  }),
                )}
              />
            )
          }
        />
      )}
    </MediaStage>
  );
}
