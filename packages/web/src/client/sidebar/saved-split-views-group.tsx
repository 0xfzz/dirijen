import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  defineSurface,
  IconButton,
} from '@dirijen/web-sdk/ui';
import { CaretRight, Plus } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useState } from 'react';

interface SavedSplitViewsGroupProps {
  readonly count: number;
  /** Set while a split view is the current route; expands the group once it becomes active. */
  readonly activePaneId?: string | null | undefined;
  readonly onCreatePane?: (() => void) | undefined;
  readonly children: ReactNode;
}

export const SavedSplitViewsGroup = defineSurface('sidebar.savedViews', SavedSplitViewsGroupView);

/**
 * FigCraft 01.2 `Folder/Views`: a collapsible "Saved Split Views (n)" header
 * with a + that starts a new split view. It is the body of the Panes tab, so it
 * starts open; opening a split view re-expands it so the active one is visible. Sits under the workspace groups
 * in the same header rhythm (24px row, 12px to the list).
 */
function SavedSplitViewsGroupView({
  count,
  activePaneId,
  onCreatePane,
  children,
}: SavedSplitViewsGroupProps) {
  const [open, setOpen] = useState(true);
  const hasActivePane = activePaneId != null;

  useEffect(() => {
    if (hasActivePane) setOpen(true);
  }, [hasActivePane]);

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-ui="saved-split-views" className="mb-3 last:mb-0">
      <div className="group/svh relative flex h-6 items-center justify-between gap-1 rounded-md px-1 select-none">
        <CollapsibleTrigger
          variant="row"
          data-ui="saved-split-views-toggle"
          className="group/svt h-6 min-h-0 min-w-0 flex-1 gap-1 px-1 py-0 hover:bg-transparent touch-or-compact:h-11 touch-or-compact:min-h-11"
        >
          <CaretRight
            size={12}
            className="shrink-0 text-muted-foreground/65 transition-transform duration-(--duration-fast) group-data-[state=open]/svt:rotate-90"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate text-ui-xs font-normal text-muted-foreground max-compact:hidden">
            {`Saved Split Views (${count})`}
          </span>
          <span className="hidden min-w-0 flex-1 truncate text-ui-xs font-normal text-muted-foreground max-compact:inline">
            Saved Split Views
          </span>
          <span className="hidden shrink-0 pr-2 text-ui-xs tabular-nums text-muted-foreground max-compact:inline">
            {count}
          </span>
        </CollapsibleTrigger>
        {onCreatePane === undefined ? null : (
          <IconButton
            label="New split view"
            size="icon-xs"
            responsiveTouch
            onClick={() => onCreatePane()}
            className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          >
            <Plus size={12} aria-hidden="true" />
          </IconButton>
        )}
      </div>
      <CollapsibleContent className="mt-3 max-compact:mt-2 max-compact:overflow-hidden max-compact:rounded-xl max-compact:border max-compact:border-border max-compact:bg-card">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
