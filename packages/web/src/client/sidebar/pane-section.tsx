import { MAX_WORKSPACE_PANE_SESSIONS, type Pane } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Overridable,
  Slot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, Columns, DotsThree, PencilSimple, Trash, X } from '@phosphor-icons/react';
import { useState } from 'react';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { defaultTemplateForCount, getPaneTemplateSlotCount } from '../thread/panes.ts';
import { sessionListTitle } from './session-title.ts';
import { useSessionDropTarget } from './use-session-drop.ts';
import type { TopLevelPaneEntry } from './workspace-grouping.ts';

interface PaneSectionProps {
  readonly entries: readonly TopLevelPaneEntry[];
  readonly activePaneId?: string | null | undefined;
  readonly selectedId?: string | null | undefined;
  readonly onOpenPane: (pane: Pane, focusSessionId?: string) => void;
  readonly onEditPane: (pane: Pane) => void;
  readonly onDeletePane: (pane: Pane) => void;
  readonly onAssignSessionToPane: (sessionId: string, paneId: string) => void;
  readonly onRemoveSessionFromPane: (sessionId: string, paneId: string) => void;
  readonly onNavigated?: (() => void) | undefined;
}

function PaneCard({
  entry: { pane, sessions },
  isActive,
  selectedId,
  onOpenPane,
  onEditPane,
  onDeletePane,
  onAssignSessionToPane,
  onRemoveSessionFromPane,
  onNavigated,
}: {
  readonly entry: TopLevelPaneEntry;
  readonly isActive: boolean;
  readonly selectedId?: string | null | undefined;
  readonly onOpenPane: (pane: Pane, focusSessionId?: string) => void;
  readonly onEditPane: (pane: Pane) => void;
  readonly onDeletePane: (pane: Pane) => void;
  readonly onAssignSessionToPane: (sessionId: string, paneId: string) => void;
  readonly onRemoveSessionFromPane: (sessionId: string, paneId: string) => void;
  readonly onNavigated?: (() => void) | undefined;
}) {
  const { dropActive, dropProps } = useSessionDropTarget((payload) => {
    onAssignSessionToPane(payload.sessionId, pane.id);
  });
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const template = pane.settings?.template ?? defaultTemplateForCount(Math.max(2, pane.sessionIds.length));
  const slotCount = getPaneTemplateSlotCount(template, MAX_WORKSPACE_PANE_SESSIONS);

  return (
    <Collapsible
      defaultOpen={true}
      data-ui="pane-tree"
      data-pane-id={pane.id}
      data-drop-target={dropActive ? 'true' : undefined}
      {...dropProps}
      className={cn(
        'mb-3 transition-colors last:mb-0',
        dropActive ? 'rounded-lg bg-sidebar-accent/45 ring-2 ring-primary/60' : '',
      )}
    >
      <div
        className={cn(
          'group/pane flex min-h-8 items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors touch-or-compact:min-h-9',
          isActive
            ? 'bg-sidebar-accent text-foreground'
            : 'text-foreground/90 hover:bg-sidebar-accent/55 hover:text-foreground',
        )}
      >
        <CollapsibleTrigger
          aria-label={`Toggle ${pane.name}`}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/75 transition-colors touch-or-compact:size-9 hover:bg-sidebar-accent hover:text-foreground [&[data-state=open]>svg]:rotate-90"
        >
          <CaretRight size={12} className="transition-transform" aria-hidden="true" />
        </CollapsibleTrigger>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="pane-open"
          data-pane-id={pane.id}
          onClick={() => {
            onOpenPane(pane);
            onNavigated?.();
          }}
          className="h-7 min-w-0 flex-1 justify-start gap-1.5 px-1 text-ui-xs font-semibold hover:bg-transparent"
        >
          <PaneTemplatePreview template={template} size="sm" className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left">{pane.name}</span>
        </Button>

        <Slot
          id="pane.card.actions"
          context={{ pane, sessions, isActive }}
          className="flex shrink-0 items-center"
        />

        <div className="relative flex h-6 min-w-7 shrink-0 items-center justify-end touch-or-compact:h-9 touch-or-compact:min-w-9">
          <span className="font-mono text-ui-2xs text-muted-foreground/80 tabular-nums transition-opacity group-hover/pane:opacity-0 group-focus-within/pane:opacity-0 touch-or-compact:opacity-0">
            {`${sessions.length}/${slotCount}`}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Pane menu for ${pane.name}`}
                className="absolute inset-0 size-6 text-muted-foreground opacity-0 transition-opacity group-hover/pane:opacity-100 group-focus-within/pane:opacity-100 focus-visible:opacity-100 touch-or-compact:opacity-100 touch-or-compact:size-9 hover:bg-sidebar-accent hover:text-foreground"
              >
                <DotsThree size={14} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem
                onSelect={() => {
                  onOpenPane(pane);
                  onNavigated?.();
                }}
              >
                <Columns size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Open pane</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onEditPane(pane)}>
                <PencilSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Edit pane…</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirmingDelete(true)}>
                <Trash size={13} className="shrink-0" aria-hidden="true" />
                <span>Delete pane</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {confirmingDelete ? (
        <Alert variant="destructive" className="mx-1.5 mt-1 px-2 py-1.5 text-ui-xs">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs">
            <span className="min-w-0 flex-1">Delete pane “{pane.name}”?</span>
            <span className="flex items-center gap-1">
              <Button
                type="button"
                variant="destructive"
                size="xs"
                onClick={() => {
                  setConfirmingDelete(false);
                  onDeletePane(pane);
                }}
              >
                Confirm
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={() => setConfirmingDelete(false)}>
                Cancel
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      <CollapsibleContent className="mt-0.5">
        {sessions.length > 0 ? (
          <ul className="ml-3 space-y-0.5 border-l border-sidebar-border/60 pl-1.5">
            {sessions.map(({ session, workspaceName }) => {
              const label = sessionListTitle(session);
              const isSelected = session.id === selectedId;
              return (
                <li
                  key={session.id}
                  className={cn(
                    'group/panerow relative flex h-8 items-center gap-1 rounded-md px-1.5 transition-colors touch-or-compact:min-h-11',
                    isSelected
                      ? 'bg-sidebar-accent text-foreground'
                      : 'text-foreground/85 hover:bg-sidebar-accent/50 hover:text-foreground',
                  )}
                >
                  <Slot
                    id="sidebar.session.overlay"
                    context={{ session }}
                    className="pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-md"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      onOpenPane(pane, session.id);
                      onNavigated?.();
                    }}
                    className="h-7 min-w-0 flex-1 justify-start px-0.5 font-normal text-inherit hover:bg-transparent hover:text-inherit"
                  >
                    <span className="min-w-0 flex-1 truncate text-left text-ui-xs">{label}</span>
                  </Button>
                  <div className="relative flex h-6 min-w-16 shrink-0 items-center justify-end touch-or-compact:h-9 touch-or-compact:min-w-9">
                    <span className="max-w-16 truncate text-ui-2xs text-muted-foreground/75 transition-opacity group-hover/panerow:opacity-0 group-focus-within/panerow:opacity-0 touch-or-compact:opacity-0">
                      {workspaceName}
                    </span>
                    <IconButton
                      label={`Remove ${label} from ${pane.name}`}
                      size="icon-sm"
                      onClick={() => onRemoveSessionFromPane(session.id, pane.id)}
                      className="absolute inset-0 ml-auto size-6 text-muted-foreground opacity-0 transition-opacity group-hover/panerow:opacity-100 group-focus-within/panerow:opacity-100 focus-visible:opacity-100 touch-or-compact:opacity-100 touch-or-compact:size-9 hover:text-destructive"
                    >
                      <X size={12} aria-hidden="true" />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-2 py-1.5 text-ui-xs text-muted-foreground/80">
            Empty grid — drag sessions from workspaces or click a slot
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Top-level Panes list rendered inside the sidebar's Panes tab. A Pane can
 * combine sessions across any workspaces; clicking a session under its Workspace
 * opens that session independently, while clicking a Pane opens its configured
 * grid layout.
 */
export function PaneSection({
  entries,
  activePaneId,
  selectedId,
  onOpenPane,
  onEditPane,
  onDeletePane,
  onAssignSessionToPane,
  onRemoveSessionFromPane,
  onNavigated,
}: PaneSectionProps) {
  if (entries.length === 0) return null;

  return (
    <Overridable
      id="sidebar.panes"
      props={{
        entries,
        activePaneId,
        selectedId,
        onOpenPane,
        onEditPane,
        onDeletePane,
        onAssignSessionToPane,
        onRemoveSessionFromPane,
        onNavigated,
      }}
      fallback={() => (
        <section aria-label="Panes" data-ui="panes-section" className="space-y-1.5">
          {entries.map((entry) => (
            <PaneCard
              key={entry.pane.id}
              entry={entry}
              isActive={activePaneId === entry.pane.id}
              selectedId={selectedId}
              onOpenPane={onOpenPane}
              onEditPane={onEditPane}
              onDeletePane={onDeletePane}
              onAssignSessionToPane={onAssignSessionToPane}
              onRemoveSessionFromPane={onRemoveSessionFromPane}
              onNavigated={onNavigated}
            />
          ))}
        </section>
      )}
    />
  );
}
