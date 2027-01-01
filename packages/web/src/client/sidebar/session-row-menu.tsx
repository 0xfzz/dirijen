/**
 * Session row action menu. Compact menus flatten "Move to…" / "Add to pane…"
 * into labeled sections, while desktop uses submenus; both branches render the
 * same shared item lists so behavior and labels cannot drift.
 */
import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import {
  ActionMenuItems,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import {
  At,
  Columns,
  DotsThreeVertical,
  FolderSimple,
  Folders,
  PencilSimple,
  Plus,
  Trash,
  UserSwitch,
  X,
} from '@phosphor-icons/react';
import { mentionSessionInActiveComposer, requestComposerMention } from '../lib/composer-mention.ts';
import { buildSessionRowMenuModel } from './session-row-menu-model.ts';
import { sessionKnownTitle } from './session-title.ts';
import { useSidebarActions } from './sidebar-context.tsx';

export interface SessionRowMenuProps {
  readonly session: Session;
  readonly compact: boolean;
  readonly title: string;
  readonly otherWorkspaces: readonly Workspace[];
  readonly canGroupToPane: boolean;
  readonly paneMembership?: { readonly pane: Pane; readonly onRemove: () => void } | undefined;
}

function MoveToWorkspaceItems({
  sessionId,
  targets,
  onMove,
}: {
  readonly sessionId: string;
  readonly targets: ReturnType<typeof buildSessionRowMenuModel>['moveTargets'];
  readonly onMove: (sessionId: string, targetWorkspaceId: string) => void;
}) {
  return (
    <>
      {targets.map((target) => (
        <DropdownMenuItem key={target.id} onSelect={() => onMove(sessionId, target.id)}>
          <FolderSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{target.name}</span>
        </DropdownMenuItem>
      ))}
    </>
  );
}

function AddToPaneItems({
  session,
  targets,
  showNewPane,
  onCreatePane,
  onAssignSessionToPane,
  separateNewPane,
}: {
  readonly session: Session;
  readonly targets: ReturnType<typeof buildSessionRowMenuModel>['paneTargets'];
  readonly showNewPane: boolean;
  readonly onCreatePane: ((session: Session) => void) | undefined;
  readonly onAssignSessionToPane: ((sessionId: string, paneId: string) => void) | undefined;
  readonly separateNewPane: boolean;
}) {
  return (
    <>
      {!showNewPane || onCreatePane === undefined ? null : (
        <DropdownMenuItem onSelect={() => onCreatePane(session)}>
          <Plus size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>New pane…</span>
        </DropdownMenuItem>
      )}
      {separateNewPane && targets.length > 0 && showNewPane && onCreatePane !== undefined ? (
        <DropdownMenuSeparator />
      ) : null}
      {onAssignSessionToPane === undefined
        ? null
        : targets.map((target) => (
            <DropdownMenuItem
              key={target.id}
              disabled={target.disabled}
              onSelect={() => {
                if (!target.disabled) onAssignSessionToPane(session.id, target.id);
              }}
            >
              <Columns size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{target.name}</span>
              <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
                {`${target.count}/${target.capacity}`}
              </span>
            </DropdownMenuItem>
          ))}
    </>
  );
}

export const SessionRowMenu = defineSurface('sidebar.sessionMenu', SessionRowMenuView);

function SessionRowMenuView({
  session,
  compact,
  title,
  otherWorkspaces,
  canGroupToPane,
  paneMembership,
}: SessionRowMenuProps) {
  const {
    panes,
    onOpenInPane,
    onAssignSessionToPane,
    onCreatePane,
    onNavigated,
    onRenameSession,
    onArchiveSession,
    onDeleteSession,
    onMoveSessionToWorkspace,
  } = useSidebarActions();

  const model = buildSessionRowMenuModel({
    compact,
    sessionId: session.id,
    otherWorkspaces: onMoveSessionToWorkspace === undefined ? [] : otherWorkspaces,
    panes,
    canGroupToPane,
    canCreatePane: onCreatePane !== undefined,
    canAssignToPane: onAssignSessionToPane !== undefined,
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${title}`}
          className="size-6 text-muted-foreground touch-or-compact:size-11 hover:bg-sidebar-accent hover:text-foreground"
        >
          <DotsThreeVertical size={14} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {paneMembership === undefined ? null : (
          <>
            <DropdownMenuItem onSelect={paneMembership.onRemove}>
              <X size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Remove from {paneMembership.pane.name}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          data-ui="session-mention-in-active"
          onSelect={() => {
            mentionSessionInActiveComposer(session, sessionKnownTitle(session));
            onNavigated?.();
          }}
        >
          <At size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Recall in active session</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          data-ui="session-delegate-to-active"
          onSelect={() => {
            const delegateTitle = sessionKnownTitle(session);
            requestComposerMention('agent-session', {
              sessionId: session.id,
              ...(delegateTitle !== undefined ? { label: delegateTitle } : {}),
            });
            onNavigated?.();
          }}
        >
          <UserSwitch size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Delegate to this session…</span>
        </DropdownMenuItem>
        {onOpenInPane === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                onOpenInPane(session.id);
                onNavigated?.();
              }}
            >
              <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Open in split pane</span>
            </DropdownMenuItem>
          </>
        )}
        {onOpenInPane !== undefined || model.showGroup ? <DropdownMenuSeparator /> : null}
        {onRenameSession === undefined ? null : (
          <DropdownMenuItem onSelect={() => onRenameSession(session)}>
            <PencilSimple size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>Rename…</span>
          </DropdownMenuItem>
        )}
        {model.showMove && onMoveSessionToWorkspace !== undefined ? (
          model.flatten ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-ui-xs text-muted-foreground">
                {model.moveLabel}
              </DropdownMenuLabel>
              <MoveToWorkspaceItems
                sessionId={session.id}
                targets={model.moveTargets}
                onMove={onMoveSessionToWorkspace}
              />
            </>
          ) : (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Folders size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{model.moveLabel}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent className="w-48 overflow-y-auto">
                  <MoveToWorkspaceItems
                    sessionId={session.id}
                    targets={model.moveTargets}
                    onMove={onMoveSessionToWorkspace}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          )
        ) : null}
        {model.showGroup ? (
          model.flatten ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-ui-xs text-muted-foreground">
                {model.groupLabel}
              </DropdownMenuLabel>
              <AddToPaneItems
                session={session}
                targets={model.paneTargets}
                showNewPane={model.showNewPane}
                onCreatePane={onCreatePane}
                onAssignSessionToPane={onAssignSessionToPane}
                separateNewPane={false}
              />
            </>
          ) : (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{model.groupLabel}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent className="w-52 overflow-y-auto">
                  <AddToPaneItems
                    session={session}
                    targets={model.paneTargets}
                    showNewPane={model.showNewPane}
                    onCreatePane={onCreatePane}
                    onAssignSessionToPane={onAssignSessionToPane}
                    separateNewPane
                  />
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          )
        ) : null}
        {onArchiveSession === undefined ? null : (
          <>
            {!model.showGroup && !model.showMove && onRenameSession === undefined ? null : (
              <DropdownMenuSeparator />
            )}
            <DropdownMenuItem onSelect={() => onArchiveSession(session)}>
              <span>{session.archived === true ? 'Restore' : 'Archive'}</span>
            </DropdownMenuItem>
          </>
        )}
        {onDeleteSession === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onDeleteSession(session)}>
              <Trash size={14} className="shrink-0" aria-hidden="true" />
              <span>Delete…</span>
            </DropdownMenuItem>
          </>
        )}
        <ActionMenuItems
          location="session.item.menu"
          scope={{
            workspaceId: session.workspaceId,
            sessionId: session.id,
            surface: 'sidebar.session',
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
