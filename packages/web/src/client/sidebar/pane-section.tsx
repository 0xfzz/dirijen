import { MAX_WORKSPACE_PANE_SESSIONS, type Pane } from '@dirijen/web-sdk';
import {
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
import { CaretRight, Columns, DotsThreeVertical, PencilSimple, Trash, X } from '@phosphor-icons/react';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { defaultTemplateForCount, getPaneTemplateSlotCount } from '../thread/panes.ts';
import { sessionListTitle } from './session-title.ts';
import { useSessionDropTarget } from './use-session-drop.ts';
import type { TopLevelPaneEntry } from './workspace-grouping.ts';

interface PaneSectionProps {
  readonly entries: readonly TopLevelPaneEntry[];
  readonly activePaneId?: string | null | undefined;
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
  onOpenPane,
  onEditPane,
  onDeletePane,
  onAssignSessionToPane,
  onRemoveSessionFromPane,
  onNavigated,
}: {
  readonly entry: TopLevelPaneEntry;
  readonly isActive: boolean;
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
        'rounded-xl border border-border/75 bg-card/55 p-1.5 transition-colors',
        isActive ? 'border-ring/65 bg-card shadow-2xs' : '',
        dropActive ? 'ring-2 ring-primary/70' : '',
      )}
    >
      <div className="group/pane flex items-center gap-1">
        <CollapsibleTrigger
          aria-label={`Toggle ${pane.name}`}
          className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground [&[data-state=open]>svg]:rotate-90"
        >
          <CaretRight size={10} weight="bold" className="transition-transform" aria-hidden="true" />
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
          className={cn(
            'h-7 min-w-0 flex-1 justify-start gap-1.5 px-1.5 text-ui-xs font-semibold',
            isActive ? 'text-foreground' : 'text-foreground/90 hover:text-foreground',
          )}
        >
          <PaneTemplatePreview template={template} size="sm" className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-left">{pane.name}</span>
          <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
            {`${sessions.length}/${slotCount}`}
          </span>
        </Button>

        <Slot id="pane.card.actions" context={{ pane, sessions, isActive }} className="flex items-center" />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Pane menu for ${pane.name}`}
              className="size-5 shrink-0 text-muted-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/pane:opacity-100 focus-within:opacity-100 hover:text-foreground"
            >
              <DotsThreeVertical size={12} weight="bold" aria-hidden="true" />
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
            <DropdownMenuItem variant="destructive" onSelect={() => onDeletePane(pane)}>
              <Trash size={13} className="shrink-0" aria-hidden="true" />
              <span>Delete pane</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CollapsibleContent className="mt-1">
        {sessions.length > 0 ? (
          <ul className="ml-2 space-y-0.5 border-l border-border/70 pl-1.5">
            {sessions.map(({ session, workspaceName }) => {
              const label = sessionListTitle(session);
              return (
                <li key={session.id} className="group/panerow flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      onOpenPane(pane, session.id);
                      onNavigated?.();
                    }}
                    className="h-7 min-w-0 flex-1 justify-start gap-1.5 px-1.5 font-normal text-foreground/90 hover:text-foreground"
                  >
                    <span className="min-w-0 flex-1 truncate text-left text-ui-xs">{label}</span>
                    <span className="max-w-20 shrink-0 truncate font-mono text-ui-2xs text-muted-foreground">
                      {workspaceName}
                    </span>
                  </Button>
                  <IconButton
                    label={`Remove ${label} from ${pane.name}`}
                    size="icon-sm"
                    onClick={() => onRemoveSessionFromPane(session.id, pane.id)}
                    className="size-5 shrink-0 text-muted-foreground opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/panerow:opacity-100 hover:text-foreground"
                  >
                    <X size={11} aria-hidden="true" />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="ml-2 border-l border-border/70 px-2 py-1 text-ui-2xs text-muted-foreground">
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
