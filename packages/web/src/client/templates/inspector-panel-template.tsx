import { defineSurface, InspectorPresentationProvider, Tabs, TabsList } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

export interface InspectorPanelTemplateProps {
  readonly activeTab: string;
  readonly onSelectTab?: ((tab: string) => void) | undefined;
  /** Optional labeled horizontal tabs below a titled compact header. */
  readonly tabs?: ReactNode;
  /** Clean title or compact dropdown switcher rendered on the left of the header. */
  readonly headerTitle?: ReactNode;
  /** Optional vertical icon rail docked on the right edge (desktop). */
  readonly rail?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

export const InspectorPanelTemplate = defineSurface('inspector.frame', InspectorPanelTemplateView);

/**
 * Pure inspector frame: either a docked vertical icon rail with a single-title
 * header (desktop), or, without a title, a horizontal tab strip that shares the
 * header row with the actions (sheets).
 */
function InspectorPanelTemplateView({
  activeTab,
  onSelectTab,
  tabs,
  headerTitle,
  rail,
  actions,
  children,
}: InspectorPanelTemplateProps) {
  const usesRail = rail !== undefined;
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });

  const syncScrollEdges = useCallback(() => {
    const el = tabListRef.current;
    if (el === null) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setScrollEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    if (usesRail) return;
    syncScrollEdges();
    const el = tabListRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncScrollEdges);
    observer.observe(el);
    return () => observer.disconnect();
  }, [usesRail, syncScrollEdges]);

  const horizontalTabs = (
    <Tabs
      value={activeTab}
      onValueChange={(next) => onSelectTab?.(next)}
      className="relative min-w-0 flex-1 gap-0 overflow-hidden touch-or-compact:gap-0"
    >
      <TabsList
        ref={tabListRef}
        variant="plain"
        aria-label="Inspector sections"
        data-ui="inspector-tabs"
        data-no-swipe="true"
        onScroll={syncScrollEdges}
        className="h-9 w-full flex-nowrap justify-start gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain pr-2 touch-pan-x scrollbar-none touch-or-compact:h-11"
      >
        {tabs}
      </TabsList>
      {scrollEdges.left ? (
        <span
          aria-hidden="true"
          data-ui="inspector-tabs-fade-left"
          className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-linear-to-r from-card to-transparent"
        />
      ) : null}
      {scrollEdges.right ? (
        <span
          aria-hidden="true"
          data-ui="inspector-tabs-fade-right"
          className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-card to-transparent"
        />
      ) : null}
    </Tabs>
  );
  return (
    <InspectorPresentationProvider
      value={{ presentation: usesRail ? 'docked' : 'sheet', overlay: !usesRail }}
    >
      <aside
        aria-label="Inspector"
        data-panel-active={activeTab}
        data-presentation={usesRail ? 'docked' : 'sheet'}
        className="@container/inspector flex h-full min-h-0 flex-row bg-sidebar text-sidebar-foreground"
      >
        {/* Docked beside its rail the panel is tinted like the sidebar; as a sheet it stays a card. */}
        <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', usesRail ? 'bg-sidebar' : 'bg-card')}>
          <div
            data-ui="inspector-header"
            data-sheet-drag-handle=""
            className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border pl-4 pr-2 select-none touch-or-compact:h-12"
          >
            <div
              className={cn(
                'flex min-h-0 min-w-0 flex-1',
                usesRail || headerTitle !== undefined ? 'items-center gap-1.5' : 'pr-1',
              )}
            >
              {usesRail || headerTitle !== undefined ? headerTitle : horizontalTabs}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
          </div>

          {headerTitle !== undefined && tabs !== undefined && !usesRail ? (
            <div className="shrink-0 border-b border-sidebar-border px-1.5">{horizontalTabs}</div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        </div>

        {usesRail ? (
          <div className="flex shrink-0 flex-col border-l border-sidebar-border bg-sidebar">
            <Tabs
              value={activeTab}
              onValueChange={(next) => onSelectTab?.(next)}
              className="flex h-full flex-col gap-0"
            >
              <TabsList
                variant="plain"
                aria-label="Inspector sections"
                aria-orientation="vertical"
                data-ui="inspector-tabs"
                data-no-swipe="true"
                className="flex h-full w-16 flex-col items-center justify-start gap-1 overflow-y-auto px-1 py-3"
              >
                {rail}
              </TabsList>
            </Tabs>
          </div>
        ) : null}
      </aside>
    </InspectorPresentationProvider>
  );
}
