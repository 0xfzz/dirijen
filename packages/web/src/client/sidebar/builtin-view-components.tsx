import { Button, EmptyState, Overridable, SegmentedControl, Skeleton } from '@dirijen/web-sdk/ui';
import { Plus } from '@phosphor-icons/react';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { paneBlueprintLabel, sidebarPaneBlueprints } from '../thread/pane-template-registry.ts';
import { PaneSection } from './pane-section.tsx';
import type { SessionsSidebarModel } from './use-sessions-sidebar.ts';
import { WorkspaceGroupSection } from './workspace-group.tsx';
import { workspaceToneByIndex } from './workspace-tone.ts';

export function WorkspacesView({ model }: { readonly model: SessionsSidebarModel }) {
  const {
    filter,
    setFilter,
    view,
    loading,
    activeList,
    groups,
    attentionBySession,
    workspaceTones,
    selectedId,
    openPaneIds,
    onCreate,
  } = model;

  return (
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
  );
}

export function PanesView({ model }: { readonly model: SessionsSidebarModel }) {
  const {
    filter,
    setFilter,
    onCreatePane,
    loading,
    panes,
    paneEntries,
    activePaneId,
    selectedId,
    attentionBySession,
    onOpenPane,
    onEditPane,
    onDeletePane,
    onAssignSessionToPane,
    onRemoveSessionFromPane,
    onNavigated,
  } = model;

  return (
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
                        <Plus size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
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
  );
}

export function WorkspacesToolbar({ model }: { readonly model: SessionsSidebarModel }) {
  if (model.archivedSessions.length === 0 && model.view !== 'archived') return null;
  return (
    <SegmentedControl
      aria-label="Conversation status filter"
      fullWidth
      value={model.view}
      onValueChange={model.setView}
      options={[
        { value: 'active', label: `Active (${model.sessions.length})` },
        { value: 'archived', label: `Archived (${model.archivedSessions.length})` },
      ]}
    />
  );
}
