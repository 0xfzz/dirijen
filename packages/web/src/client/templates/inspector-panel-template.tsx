import { Tabs, TabsList } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';

export interface InspectorPanelTemplateProps {
  readonly activeTab: string;
  readonly onSelectTab?: ((tab: string) => void) | undefined;
  readonly tabs?: ReactNode;
  /** Clean title or compact dropdown switcher rendered on the left of the header. */
  readonly headerTitle?: ReactNode;
  /** Optional vertical icon rail docked on the right edge (desktop). */
  readonly rail?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

/**
 * Pure inspector frame: supports either a docked vertical icon rail with a
 * clean single-title header (desktop) or a compact header switcher (mobile).
 * Legacy callers passing `tabs` without `rail` still get a horizontal tab strip.
 */
export function InspectorPanelTemplate({
  activeTab,
  onSelectTab,
  tabs,
  headerTitle,
  rail,
  actions,
  children,
}: InspectorPanelTemplateProps) {
  const usesRail = rail !== undefined;
  return (
    <aside
      aria-label="Inspector"
      data-panel-active={activeTab}
      className="@container/inspector flex h-full min-h-0 flex-row bg-sidebar text-sidebar-foreground pt-[env(safe-area-inset-top)]"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          data-ui="inspector-header"
          data-sheet-drag-handle=""
          className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-2.5 select-none touch-or-compact:h-12"
        >
          {usesRail || headerTitle !== undefined ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">{headerTitle}</div>
          ) : (
            <Tabs
              value={activeTab}
              onValueChange={(next) => onSelectTab?.(next)}
              className="min-w-0 flex-1 gap-0 overflow-hidden touch-or-compact:gap-0"
            >
              <TabsList
                variant="plain"
                aria-label="Inspector sections"
                data-ui="inspector-tabs"
                data-no-swipe="true"
                className="h-8 w-full flex-nowrap justify-start gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain touch-pan-x scroll-fade-r touch-or-compact:h-10"
              >
                {tabs}
              </TabsList>
            </Tabs>
          )}
          <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
        </div>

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
              className="flex h-full w-10 flex-col items-center justify-start gap-1 overflow-y-auto px-1 py-1.5"
            >
              {rail}
            </TabsList>
          </Tabs>
        </div>
      ) : null}
    </aside>
  );
}
