import { renderWithPluginSdk } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  Kbd,
  Overridable,
  PluginErrorBoundary,
  ScrollArea,
  SearchInput,
  SegmentedControl,
  Skeleton,
  Slot,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { Plus } from '@phosphor-icons/react';
import { modKeyLabel } from '../lib/platform.ts';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { paneBlueprintLabel, sidebarPaneBlueprints } from '../thread/pane-template-registry.ts';
import { PaneSection } from './pane-section.tsx';
import type { useSessionsSidebarModel } from './use-sessions-sidebar.ts';
import { WorkspaceGroupSection } from './workspace-group.tsx';
import { workspaceToneByIndex } from './workspace-tone.ts';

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
    view,
    archivedSessions,
    sessions,
    workspaces,
    panes,
    loading,
    error,
    activeList,
    groups,
    paneEntries,
    attentionBySession,
    workspaceTones,
    selectedId,
    openPaneIds,
    activePaneId,
    onCreate,
    onCreatePane,
    onOpenPane,
    onEditPane,
    onDeletePane,
    onAssignSessionToPane,
    onRemoveSessionFromPane,
    onNavigated,
  } = model;

  return (
    <Tabs
      value={activeNavView}
      onValueChange={(next) => {
        const matched = sidebarViews.find((tab) => tab.id === next);
        setNavView(matched ? matched.id : 'workspaces');
        if (next !== 'workspaces') setView('active');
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
              {tab.spec.label({
                workspaces: workspaces.length,
                panes: panes.length,
                sessions: sessions.length,
              })}
            </TabsTrigger>
          ))}
        </TabsList>
        <SearchInput
          ref={filterRef}
          value={filter}
          onValueChange={setFilter}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            const rows = Array.from(
              document.querySelectorAll<HTMLElement>(
                '[data-ui="sessions-sidebar"] [data-ui="sidebar-session-row"]',
              ),
            );
            if (rows.length === 0) return;
            event.preventDefault();
            const target = event.key === 'ArrowDown' ? rows[0] : rows[rows.length - 1];
            target?.focus();
          }}
          placeholder="Search chats…"
          aria-label="Filter conversations"
          clearLabel="Clear filter"
          trailingHint={<Kbd className="hidden wide:inline-flex">{`${modKeyLabel()}K`}</Kbd>}
          className="bg-background/60 compact:text-ui-md"
        />

        {activeNavView === 'workspaces' && (archivedSessions.length > 0 || view === 'archived') ? (
          <SegmentedControl
            aria-label="Conversation status filter"
            fullWidth
            value={view}
            onValueChange={setView}
            options={[
              { value: 'active', label: `Active (${sessions.length})` },
              { value: 'archived', label: `Archived (${archivedSessions.length})` },
            ]}
          />
        ) : null}
      </div>

      {error === null ? null : (
        <div className="px-2.5 pb-2">
          <Alert variant="destructive" className="px-3 py-2">
            <AlertDescription className="text-ui-xs">{error}</AlertDescription>
          </Alert>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        {sidebarViews.some((entry) => entry.id === 'workspaces' && entry.layer === 'builtin') ? (
          <TabsContent value="workspaces">
            <nav aria-label="Conversation history" className="px-2 pt-0.5 pb-3">
              {loading && activeList.length === 0 ? (
                <div className="space-y-2 px-2 py-2">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-8 w-full rounded-md" />
                  <Skeleton className="h-8 w-full rounded-md" />
                  <span className="sr-only">Loading…</span>
                </div>
              ) : groups.length === 0 ? (
                <div className="py-2">
                  <Overridable
                    id="sidebar.empty.workspaces"
                    props={{ filter, view }}
                    fallback={() => (
                      <EmptyState
                        variant="list"
                        title={
                          filter.trim() !== ''
                            ? `No matches for "${filter.trim()}"`
                            : view === 'archived'
                              ? 'No archived chats'
                              : 'No conversations yet'
                        }
                        {...(filter.trim() !== ''
                          ? {}
                          : {
                              hint:
                                view === 'archived'
                                  ? 'Archived conversations will appear here.'
                                  : 'Start a new conversation to see it grouped by workspace.',
                            })}
                        {...(filter.trim() !== ''
                          ? {
                              action: (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setFilter('')}
                                  className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                                >
                                  Clear search
                                </Button>
                              ),
                            }
                          : view !== 'archived' && onCreate !== undefined
                            ? {
                                action: (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={onCreate}
                                    className="min-h-9 gap-1 touch-or-compact:min-h-11"
                                  >
                                    <Plus size={13} aria-hidden="true" />
                                    <span>New conversation</span>
                                  </Button>
                                ),
                              }
                            : {})}
                      />
                    )}
                  />
                </div>
              ) : (
                groups.map((group, groupIndex) => (
                  <WorkspaceGroupSection
                    key={group.workspace.id}
                    group={group}
                    tone={workspaceTones.get(group.workspace.id) ?? workspaceToneByIndex(groupIndex)}
                    view={view}
                    selectedId={selectedId}
                    openPaneIds={openPaneIds}
                    attentionBySession={attentionBySession}
                    forceExpanded={filter.trim() !== ''}
                  />
                ))
              )}
            </nav>
          </TabsContent>
        ) : null}

        {sidebarViews.some((entry) => entry.id === 'panes' && entry.layer === 'builtin') ? (
          <TabsContent value="panes">
            <div className="px-2 pt-0.5 pb-3">
              {loading && panes.length === 0 ? (
                <div className="space-y-2 px-2 py-3">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-11 w-full rounded-lg" />
                  <span className="sr-only">Loading…</span>
                </div>
              ) : paneEntries.length === 0 ? (
                <div className="py-2">
                  <Overridable
                    id="sidebar.empty.panes"
                    props={{ filter, onCreatePane }}
                    fallback={() =>
                      filter.trim() !== '' ? (
                        <EmptyState
                          variant="list"
                          title={`No matches for "${filter.trim()}"`}
                          action={
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setFilter('')}
                              className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                            >
                              Clear search
                            </Button>
                          }
                        />
                      ) : (
                        <div data-ui="sidebar-empty-panes" className="px-2.5 py-3">
                          <p className="text-ui-xs font-medium text-foreground/90">Saved layouts</p>
                          <p className="mt-0.5 text-ui-xs text-muted-foreground">
                            Pin sessions across repos into a reusable split view:
                          </p>
                          <div className="mt-2.5 space-y-1.5">
                            {sidebarPaneBlueprints(3).map((template) => (
                              <Button
                                key={template.id}
                                type="button"
                                variant="outline"
                                size="sm"
                                data-ui="pane-blueprint"
                                data-template-id={template.id}
                                disabled={onCreatePane === undefined}
                                onClick={() => onCreatePane?.(undefined, template.id)}
                                className="h-auto min-h-9 w-full justify-between gap-2 px-2.5 py-2 font-normal touch-or-compact:min-h-11"
                              >
                                <span className="flex min-w-0 items-center gap-2.5">
                                  <PaneTemplatePreview
                                    template={template.id}
                                    size="md"
                                    className="shrink-0 text-muted-foreground"
                                  />
                                  <span className="truncate text-ui-sm">{paneBlueprintLabel(template)}</span>
                                </span>
                                <Plus
                                  size={14}
                                  className="shrink-0 text-muted-foreground"
                                  aria-hidden="true"
                                />
                              </Button>
                            ))}
                          </div>
                          {onCreatePane === undefined ? null : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => onCreatePane()}
                              className="mt-1 min-h-9 w-full justify-start gap-1 px-2 text-muted-foreground touch-or-compact:min-h-11"
                            >
                              <Plus size={13} aria-hidden="true" />
                              <span>Custom layout…</span>
                            </Button>
                          )}
                        </div>
                      )
                    }
                  />
                </div>
              ) : onOpenPane !== undefined &&
                onCreatePane !== undefined &&
                onEditPane !== undefined &&
                onDeletePane !== undefined &&
                onAssignSessionToPane !== undefined &&
                onRemoveSessionFromPane !== undefined ? (
                <PaneSection
                  entries={paneEntries}
                  activePaneId={activePaneId}
                  selectedId={selectedId}
                  attentionBySession={attentionBySession}
                  onOpenPane={onOpenPane}
                  onEditPane={onEditPane}
                  onDeletePane={onDeletePane}
                  onAssignSessionToPane={onAssignSessionToPane}
                  onRemoveSessionFromPane={onRemoveSessionFromPane}
                  onNavigated={onNavigated}
                />
              ) : null}
            </div>
          </TabsContent>
        ) : null}

        {sidebarViews
          .filter((entry) => entry.layer !== 'builtin' || (entry.id !== 'workspaces' && entry.id !== 'panes'))
          .map((entry) => (
            <TabsContent key={entry.id} value={entry.id}>
              <PluginErrorBoundary pluginId={entry.pluginId} resetKey={`${entry.pluginId}:${entry.id}`}>
                {renderWithPluginSdk(entry.sdk, entry.spec.render({ filter, loading, error }))}
              </PluginErrorBoundary>
            </TabsContent>
          ))}
      </ScrollArea>
    </Tabs>
  );
}
