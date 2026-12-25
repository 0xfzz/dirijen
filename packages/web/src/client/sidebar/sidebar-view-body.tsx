import { renderWithPluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Kbd,
  PluginErrorBoundary,
  ScrollArea,
  SearchInput,
  Slot,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { modKeyLabel } from '../lib/platform.ts';
import type { SidebarViewHostRenderContext } from './builtin-views.ts';
import { useSidebarRowFocus } from './sidebar-row-focus.tsx';
import { renderSidebarViewToolbar } from './sidebar-view-contract.ts';
import type { useSessionsSidebarModel } from './use-sessions-sidebar.ts';

export type SidebarModel = ReturnType<typeof useSessionsSidebarModel>;

export function SidebarViewBody({ model }: { readonly model: SidebarModel }) {
  const {
    filter,
    setFilter,
    filterRef,
    sidebarViews,
    activeNavView,
    setNavView,
    setView,
    sessions,
    workspaces,
    panes,
    loading,
    error,
  } = model;

  const renderContext: SidebarViewHostRenderContext = {
    filter,
    loading,
    error,
    counts: {
      workspaces: workspaces.length,
      panes: panes.length,
      sessions: sessions.length,
    },
    model,
  };
  const activeContribution = sidebarViews.find((entry) => entry.id === activeNavView);
  const toolbar =
    activeContribution === undefined
      ? null
      : renderSidebarViewToolbar(activeContribution.spec, renderContext);
  const rowFocus = useSidebarRowFocus();

  return (
    <Tabs
      value={activeNavView}
      onValueChange={(next) => {
        const matched = sidebarViews.find((tab) => tab.id === next);
        if (matched === undefined) return;
        setNavView(matched.id);
        setView('active');
      }}
      className="min-h-0 flex-1 flex-col gap-0 touch-or-compact:gap-0"
    >
      <div className="shrink-0 space-y-2 px-2.5 py-2">
        <Slot id="sidebar.header" className="flex flex-wrap items-center gap-1" />
        <TabsList aria-label="Sidebar sections" data-ui="sidebar-view-tabs" className="w-full">
          {sidebarViews.map((tab) => (
            <TabsTrigger
              key={tab.id}
              value={tab.id}
              data-ui={tab.spec.dataUi ?? `sidebar-view-${tab.id}`}
              className="flex-1"
            >
              {tab.spec.label(renderContext.counts)}
            </TabsTrigger>
          ))}
        </TabsList>
        <SearchInput
          ref={filterRef}
          value={filter}
          onValueChange={setFilter}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            if (rowFocus.focusEdge(event.key === 'ArrowDown' ? 'first' : 'last')) {
              event.preventDefault();
            }
          }}
          placeholder="Search chats…"
          aria-label="Filter conversations"
          clearLabel="Clear filter"
          trailingHint={<Kbd className="hidden wide:inline-flex">{`${modKeyLabel()}K`}</Kbd>}
          className="bg-background/60 compact:text-ui-md"
        />
        {toolbar}
      </div>

      {error === null ? null : (
        <div className="px-2.5 pb-2">
          <Alert variant="destructive" className="px-3 py-2">
            <AlertDescription className="text-ui-xs">{error}</AlertDescription>
          </Alert>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        {sidebarViews.map((entry) => (
          <TabsContent key={entry.id} value={entry.id}>
            <PluginErrorBoundary pluginId={entry.pluginId} resetKey={`${entry.pluginId}:${entry.id}`}>
              {renderWithPluginSdk(entry.sdk, entry.spec.render(renderContext))}
            </PluginErrorBoundary>
          </TabsContent>
        ))}
      </ScrollArea>
    </Tabs>
  );
}
