import { renderWithPluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  defineSurface,
  Kbd,
  PluginErrorBoundary,
  ScrollArea,
  SearchInput,
  SegmentedControl,
  Slot,
} from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';
import { formatChordForPlatform } from '../lib/keyboard-chord.ts';
import { IS_APPLE_PLATFORM, modKeyLabel } from '../lib/platform.ts';
import type { SidebarViewHostRenderContext } from './builtin-views.ts';
import { useSidebarRowFocus } from './sidebar-row-focus.tsx';
import { renderSidebarViewToolbar } from './sidebar-view-contract.ts';
import type { useSessionsSidebarModel } from './use-sessions-sidebar.ts';

export type SidebarModel = ReturnType<typeof useSessionsSidebarModel>;

export const SidebarViewBody = defineSurface('sidebar.viewBody', SidebarViewBodyView);

/**
 * Sidebar body: the lead section (waiting agents), view switcher and search stay
 * put while only the active view's list scrolls. Touch and compact screens are
 * short, so there the whole body scrolls as one to keep the list reachable.
 * The active registered view owns its toolbar and list inside one error boundary.
 */
function SidebarViewBodyView({ model, lead }: { readonly model: SidebarModel; readonly lead?: ReactNode }) {
  const {
    filter,
    setFilter,
    filterRef,
    sidebarViews,
    sessions,
    workspaces,
    panes,
    loading,
    error,
    activeNavView,
    setNavView,
  } = model;

  const rowFocus = useSidebarRowFocus();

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
  const activeView = sidebarViews.find((entry) => entry.id === activeNavView);

  return (
    <div
      data-ui="sidebar-body"
      className="flex min-h-0 flex-1 flex-col touch-or-compact:block touch-or-compact:overflow-y-auto touch-or-compact:overscroll-contain touch-or-compact:scrollbar-none"
    >
      {lead}
      <div className="space-y-2 px-3 pt-1 pb-2">
        <Slot id="sidebar.header" className="flex flex-wrap items-center gap-1" />
        <SegmentedControl
          aria-label="Sidebar views"
          fullWidth
          value={activeNavView}
          onValueChange={setNavView}
          options={sidebarViews.map((entry) => ({
            value: entry.id,
            label: entry.spec.label(renderContext.counts),
          }))}
          className="touch-or-compact:[&_button]:h-11 touch-or-compact:[&_button]:min-h-11"
        />
        <div className="flex flex-wrap items-center gap-2">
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
            trailingHint={
              <Kbd className="hidden @[272px]/sidebar:[@media(hover:hover)]:inline-flex">
                {formatChordForPlatform('mod+shift+f', IS_APPLE_PLATFORM, modKeyLabel())}
              </Kbd>
            }
            surface="control"
            size="sm"
            wrapperClassName="min-w-0 flex-1"
          />
          {activeView === undefined ? null : (
            <PluginErrorBoundary
              key={`${activeView.pluginId}:${activeView.id}:toolbar`}
              pluginId={activeView.pluginId}
              resetKey={`${activeView.pluginId}:${activeView.id}`}
            >
              {renderSidebarViewToolbar(activeView.spec, renderContext)}
            </PluginErrorBoundary>
          )}
        </div>
      </div>

      {error === null ? null : (
        <div className="px-3 pb-2">
          <Alert variant="destructive" className="px-3 py-2">
            <AlertDescription className="text-ui-xs">{error}</AlertDescription>
          </Alert>
        </div>
      )}

      {/* The inner viewport must not trap touch scrolling when the body scrolls. */}
      <ScrollArea className="min-h-0 flex-1" viewportClassName="touch-or-compact:overscroll-auto">
        <div className="px-3 pt-2 pb-3">
          {activeView === undefined ? null : (
            <PluginErrorBoundary
              key={`${activeView.pluginId}:${activeView.id}`}
              pluginId={activeView.pluginId}
              resetKey={`${activeView.pluginId}:${activeView.id}`}
            >
              {renderWithPluginSdk(activeView.sdk, activeView.spec.render(renderContext))}
            </PluginErrorBoundary>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
