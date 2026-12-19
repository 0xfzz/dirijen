import { Tabs, TabsList } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';

export interface InspectorPanelTemplateProps {
  readonly activeTab: string;
  readonly onSelectTab?: ((tab: string) => void) | undefined;
  readonly tabs: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}

/**
 * Pure inspector frame: tab strip, action area, and body without reading app
 * state. Tab triggers and body content are supplied as slots.
 */
export function InspectorPanelTemplate({
  activeTab,
  onSelectTab,
  tabs,
  actions,
  children,
}: InspectorPanelTemplateProps) {
  return (
    <aside
      aria-label="Inspector"
      data-panel-active={activeTab}
      className="@container/inspector flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground pt-[env(safe-area-inset-top)]"
    >
      {/*
        Keep the inspector tab strip on a single non-wrapping row with matching
        tab heights and `overflow-y-hidden touch-pan-x`, so WebKit/iOS Safari can
        scroll horizontally without ever vertically scrolling or clipping tabs.
      */}
      <div
        data-ui="inspector-header"
        data-sheet-drag-handle=""
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-2.5 select-none touch-or-compact:h-12"
      >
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
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </aside>
  );
}
