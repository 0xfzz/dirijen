import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  defineSurface,
  EmptyState,
  IconButton,
  Skeleton,
} from '@dirijen/web-sdk/ui';
import { FunnelSimple, Plus, X } from '@phosphor-icons/react';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { paneBlueprintLabel, sidebarPaneBlueprints } from '../thread/pane-template-registry.ts';
import { PaneSection } from './pane-section.tsx';
import { SavedSplitViewsGroup } from './saved-split-views-group.tsx';
import type { SessionsSidebarModel } from './use-sessions-sidebar.ts';
import { WorkspaceGroupSection } from './workspace-group.tsx';
import { workspaceToneByIndex } from './workspace-tone.ts';

function WorkspacesEmpty({
  filter,
  view,
  onClearFilter,
}: {
  readonly filter: string;
  readonly view: SessionsSidebarModel['view'];
  readonly onClearFilter: () => void;
}) {
  return (
    <EmptyState
      variant="list"
      centerOnCompact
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
                : 'Start a new chat to run an agent in one of your workspaces.',
          })}
      {...(filter.trim() !== ''
        ? {
            action: (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClearFilter}
                className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
              >
                Clear search
              </Button>
            ),
          }
        : {})}
    />
  );
}

function PanesEmpty({
  filter,
  onCreatePane,
  onClearFilter,
}: {
  readonly filter: string;
  readonly onCreatePane: SessionsSidebarModel['onCreatePane'];
  readonly onClearFilter: () => void;
}) {
  return filter.trim() !== '' ? (
    <EmptyState
      variant="list"
      title={`No matches for "${filter.trim()}"`}
      action={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClearFilter}
          className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
        >
          Clear search
        </Button>
      }
    />
  ) : (
    <div data-ui="sidebar-empty-panes" className="px-2.5 py-3">
      <p className="text-ui-xs font-medium text-foreground/90">Saved layouts</p>
      <p className="mt-0.5 type-caption text-muted-foreground">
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
  );
}

const WorkspacesEmptySurface = defineSurface('sidebar.empty.workspaces', WorkspacesEmpty);
const PanesEmptySurface = defineSurface('sidebar.empty.panes', PanesEmpty);

export const WorkspacesView = defineSurface('sidebar.workspaces', WorkspacesViewView);

function WorkspacesViewView({ model }: { readonly model: SessionsSidebarModel }) {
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
  } = model;

  return (
    <nav aria-label="Conversation history" className="pb-3">
      {loading && activeList.length === 0 ? (
        <div className="space-y-2 px-2 py-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-full rounded-md" />
          <Skeleton className="h-8 w-full rounded-md" />
          <span className="sr-only">Loading…</span>
        </div>
      ) : groups.length === 0 ? (
        <div className="py-2">
          <WorkspacesEmptySurface filter={filter} view={view} onClearFilter={() => setFilter('')} />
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

export const PanesView = defineSurface('sidebar.paneViews', PanesViewView);

function PanesViewView({ model }: { readonly model: SessionsSidebarModel }) {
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
    <SavedSplitViewsGroup count={panes.length} activePaneId={activePaneId} onCreatePane={onCreatePane}>
      {loading && panes.length === 0 ? (
        <div className="space-y-2 px-2 py-3">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-11 w-full rounded-lg" />
          <span className="sr-only">Loading…</span>
        </div>
      ) : paneEntries.length === 0 ? (
        <div className="py-2">
          <PanesEmptySurface
            filter={filter}
            onCreatePane={onCreatePane}
            onClearFilter={() => setFilter('')}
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
    </SavedSplitViewsGroup>
  );
}

export const WorkspacesToolbar = defineSurface('sidebar.toolbar', WorkspacesToolbarView);

function WorkspacesToolbarView({ model }: { readonly model: SessionsSidebarModel }) {
  if (model.archivedSessions.length === 0 && model.view !== 'archived') return null;
  const activeLabel = `Active (${model.sessions.length})`;
  const archivedLabel = `Archived (${model.archivedSessions.length})`;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton
            label="Conversation status filter"
            size="icon-sm"
            data-ui="sidebar-status-filter"
            className="size-8 shrink-0 text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
          >
            <FunnelSimple
              size={15}
              weight={model.view === 'archived' ? 'fill' : 'regular'}
              aria-hidden="true"
            />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuRadioGroup
            value={model.view}
            onValueChange={(next) => model.setView(next === 'archived' ? 'archived' : 'active')}
          >
            <DropdownMenuRadioItem value="active">{activeLabel}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="archived">{archivedLabel}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {model.view === 'archived' ? (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          data-ui="sidebar-status-chip"
          aria-label="Show active conversations"
          onClick={() => model.setView('active')}
          className="mr-auto gap-1.5 rounded-full touch-or-compact:min-h-11"
        >
          <span>{archivedLabel}</span>
          <X size={12} aria-hidden="true" />
        </Button>
      ) : null}
    </>
  );
}
