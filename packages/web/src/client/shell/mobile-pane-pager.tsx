import { Button, defineSurface, IconButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { MOBILE_MAX_VISIBLE_PANES } from '../thread/panes.ts';

export const MobilePanePager = defineSurface('pane.pager', MobilePanePagerView);

/** Which page of split panes is showing, and the way to the others, on compact screens. */
function MobilePanePagerView({
  mobilePage,
  mobilePages,
  effectiveSlotCount,
  onMobilePageChange,
  dotsOnly = false,
}: {
  readonly mobilePage: number;
  readonly mobilePages: number;
  readonly effectiveSlotCount: number;
  readonly onMobilePageChange: (page: number) => void;
  /** Phone: just the dots, under the title. Swiping the bar or tapping a dot turns the page. */
  readonly dotsOnly?: boolean;
}) {
  const pageStart = mobilePage * MOBILE_MAX_VISIBLE_PANES + 1;
  const pageEnd = Math.min(effectiveSlotCount, pageStart + MOBILE_MAX_VISIBLE_PANES - 1);
  const pageLabel =
    pageStart === pageEnd
      ? `${pageStart}/${effectiveSlotCount}`
      : `${pageStart}–${pageEnd}/${effectiveSlotCount}`;
  return (
    <div
      data-ui="mobile-pane-pager"
      className={cn(
        'flex items-center gap-0 rounded-md px-0 @[420px]/workspace:gap-0.5 @[420px]/workspace:px-0.5',
        dotsOnly ? 'h-5' : 'h-8 touch-or-compact:h-auto',
      )}
    >
      {dotsOnly ? null : (
        <IconButton
          label="Previous panes"
          size="icon-xs"
          responsiveTouch
          data-ui="mobile-pane-prev"
          disabled={mobilePage <= 0}
          onClick={() => onMobilePageChange(Math.max(0, mobilePage - 1))}
          className="rounded-md"
        >
          <CaretLeft size={12} aria-hidden="true" />
        </IconButton>
      )}
      <nav
        className={cn(
          'items-center gap-0 px-0 @[420px]/workspace:gap-0.5 @[420px]/workspace:px-0.5',
          dotsOnly ? 'flex' : 'hidden @[380px]/workspace:flex',
        )}
        aria-label="Mobile pane pages"
      >
        {Array.from({ length: mobilePages }, (_, idx) => `page-${idx + 1}`).map((pageKey, pageIdx) => {
          const isCurrent = pageIdx === mobilePage;
          return (
            <Button
              key={pageKey}
              type="button"
              variant="ghost"
              size="lg"
              data-ui="mobile-pane-dot"
              data-page-index={pageIdx}
              aria-label={`Page ${pageIdx + 1} of ${mobilePages}`}
              aria-current={isCurrent ? 'page' : undefined}
              onClick={() => onMobilePageChange(pageIdx)}
              className={cn(
                "w-6 min-w-6 shrink-0 items-center justify-center rounded-md p-0 coarse:before:absolute coarse:before:inset-x-0 coarse:before:-inset-y-1 coarse:before:content-[''] hover:bg-transparent",
                dotsOnly
                  ? 'h-6 min-h-6 coarse:before:-inset-y-2.5'
                  : 'h-8 min-h-6 touch-or-compact:h-9 touch-or-compact:min-h-9',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'rounded-full transition-all duration-(--duration-fast)',
                  isCurrent ? 'h-1.5 w-3 bg-brand' : 'size-1.5 bg-muted-foreground/45',
                )}
              />
            </Button>
          );
        })}
      </nav>
      {dotsOnly ? null : (
        <>
          <span
            data-ui="mobile-pane-page-label"
            className="inline px-1 text-ui-xs text-muted-foreground tabular-nums @[380px]/workspace:hidden"
          >
            {pageLabel}
          </span>
          <IconButton
            label="Next panes"
            size="icon-xs"
            responsiveTouch
            data-ui="mobile-pane-next"
            disabled={mobilePage >= mobilePages - 1}
            onClick={() => onMobilePageChange(Math.min(mobilePages - 1, mobilePage + 1))}
            className="rounded-md"
          >
            <CaretRight size={12} aria-hidden="true" />
          </IconButton>
        </>
      )}
      <output className="sr-only" aria-live="polite">
        {`Page ${mobilePage + 1} of ${mobilePages}`}
      </output>
    </div>
  );
}
