import { Button, defineSurface, EmptyState } from '@dirijen/web-sdk/ui';
import { Columns, SquaresFour } from '@phosphor-icons/react';

export interface SplitViewEmptyStateProps {
  /** Opens the new-pane dialog; omitted where no pane dialog exists, so no dead button renders. */
  readonly onCreateSplitView?: (() => void) | undefined;
  /** Reveals the per-slot pickers (drag, dropdown) the design leaves out of this frame. */
  readonly onShowSlots: () => void;
}

export const SplitViewEmptyState = defineSurface('pane.splitEmpty', SplitViewEmptyStateView);

/** FigCraft 09.1: a saved split view with no chats yet. */
function SplitViewEmptyStateView({ onCreateSplitView, onShowSlots }: SplitViewEmptyStateProps) {
  return (
    <section
      aria-label="Empty split view"
      data-ui="split-view-empty"
      className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto bg-background"
    >
      <EmptyState
        icon={<SquaresFour size={28} aria-hidden="true" />}
        title="Keep two or more chats side by side"
        hint="Pick any of the 8 layouts to watch multiple tasks at once."
        action={
          <div className="flex flex-wrap items-center justify-center gap-2">
            {onCreateSplitView === undefined ? null : (
              <Button
                type="button"
                variant="default"
                size="sm"
                responsiveTouch
                onClick={() => onCreateSplitView()}
              >
                <Columns size={12} aria-hidden="true" />
                Create split view
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              responsiveTouch
              data-ui="split-view-assign-slots"
              onClick={() => onShowSlots()}
              className="text-muted-foreground"
            >
              Assign chats to slots
            </Button>
          </div>
        }
      />
    </section>
  );
}
