import type { Session } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Overridable,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, DotsThree, GitBranch, PencilSimple, Plus } from '@phosphor-icons/react';
import { type CSSProperties, Fragment, type ReactNode } from 'react';
import {
  type SessionCoordinationMeta,
  useCoordinationLineage,
} from '../coordination/use-coordination-lineage.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { hasDraggedSessionType } from './session-drag.ts';
import { SessionRowItem } from './session-row.tsx';
import { useSidebarActions } from './sidebar-context.tsx';
import { useSessionDropTarget } from './use-session-drop.ts';
import { useWorkspaceCollapsed } from './workspace-collapse.ts';
import type { WorkspaceGroup } from './workspace-grouping.ts';
import type { WorkspaceTone } from './workspace-tone.ts';

interface WorkspaceGroupSectionProps {
  readonly group: WorkspaceGroup;
  readonly tone?: WorkspaceTone | undefined;
  readonly view: 'active' | 'archived';
  readonly selectedId: string | null;
  readonly openPaneIds?: ReadonlySet<string> | undefined;
  readonly attentionBySession: ReadonlyMap<string, number>;
  readonly forceExpanded?: boolean | undefined;
}

export function WorkspaceGroupSection({
  group,
  tone,
  view,
  selectedId,
  openPaneIds,
  attentionBySession,
  forceExpanded = false,
}: WorkspaceGroupSectionProps) {
  const {
    draggingSession,
    onCreateInWorkspace,
    onEditWorkspace,
    onCreateWorktree,
    onMoveSessionToWorkspace,
  } = useSidebarActions();

  const ws = group.workspace;
  const visibleSessions = group.allSessions;
  const latestSessionCwd = visibleSessions[0]?.cwd ?? '';
  const [collapsed, setCollapsed] = useWorkspaceCollapsed(ws.id);
  const isOpen = forceExpanded || !collapsed;
  const hasActions =
    (onCreateInWorkspace !== undefined && view === 'active') ||
    onEditWorkspace !== undefined ||
    (onCreateWorktree !== undefined && latestSessionCwd !== '');

  const coordinationLineage = useCoordinationLineage();
  const { dropActive: isDropTarget, dropProps } = useSessionDropTarget(
    (payload) => {
      if (payload.sourceWorkspaceId !== ws.id) {
        onMoveSessionToWorkspace?.(payload.sessionId, ws.id);
      }
    },
    {
      canAccept: (dataTransfer) => {
        if (onMoveSessionToWorkspace === undefined) return false;
        if (draggingSession != null) return draggingSession.sourceWorkspaceId !== ws.id;
        return hasDraggedSessionType(dataTransfer);
      },
      fallbackPayload: draggingSession,
    },
  );

  const isDropAvailable = draggingSession != null && draggingSession.sourceWorkspaceId !== ws.id;
  const toneStyle =
    tone === undefined
      ? undefined
      : ({
          '--workspace-tone-accent': tone.accent,
          '--workspace-tone-bg': tone.bg,
          '--workspace-tone-border': tone.border,
          '--workspace-tone-active': tone.active,
        } as CSSProperties);

  return (
    <Collapsible
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!forceExpanded) setCollapsed(!nextOpen);
      }}
      data-workspace-id={ws.id}
      data-tone={tone?.index}
      data-drop-target={isDropTarget ? 'true' : undefined}
      {...dropProps}
      style={toneStyle}
      className={cn(
        'group/ws mb-3 transition-colors last:mb-0',
        isDropTarget ? 'rounded-lg bg-sidebar-accent/45 ring-2 ring-primary/60' : '',
        isDropAvailable && !isDropTarget
          ? 'rounded-lg outline-1 outline-dashed outline-border -outline-offset-1'
          : '',
      )}
    >
      <div
        className={cn(
          'group/ws-header relative flex items-center justify-between gap-1 rounded-md px-1.5 py-0.5 select-none',
          tone !== undefined &&
            'border border-(--workspace-tone-border) bg-(--workspace-tone-bg) transition-colors hover:bg-(--workspace-tone-active)',
        )}
      >
        <CollapsibleTrigger className="group/ws-trigger flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 text-left transition-colors hover:text-foreground touch-or-compact:min-h-9">
          <CaretRight
            size={11}
            className={cn(
              'shrink-0 transition-transform duration-(--duration-fast) group-data-[state=open]/ws-trigger:rotate-90',
              tone !== undefined ? 'text-(--workspace-tone-accent)' : 'text-muted-foreground/65',
            )}
            aria-hidden="true"
          />
          <DisplayTarget
            input={{
              id: `ws:${ws.id}`,
              domain: 'sidebar.workspace',
              kind: 'workspace',
              surface: 'sidebar',
              payload: { workspace: ws, count: group.totalCount },
              context: { workspace: ws, compact: true },
            }}
            compact
            fallback={
              <span className="min-w-0 flex-1 truncate text-ui-xs font-semibold text-foreground/80">
                {ws.name}
              </span>
            }
          />
        </CollapsibleTrigger>

        {isDropTarget ? (
          <Badge variant="info-subtle" size="sm" className="shrink-0">
            Drop here
          </Badge>
        ) : (
          <div className="relative flex h-6 shrink-0 items-center justify-end touch-or-compact:h-9">
            <span
              className={cn(
                'pointer-events-none absolute right-0.5 text-ui-xs text-muted-foreground tabular-nums transition-opacity',
                hasActions
                  ? 'touch-or-compact:hidden group-hover/ws-header:opacity-0 group-focus-within/ws-header:opacity-0'
                  : '',
              )}
            >
              {group.totalCount}
            </span>
            {hasActions ? (
              <div className="flex items-center gap-0.5 opacity-0 transition-opacity touch-or-compact:opacity-100 group-hover/ws-header:opacity-100 group-focus-within/ws-header:opacity-100">
                {onCreateInWorkspace === undefined || view !== 'active' ? null : (
                  <IconButton
                    label={`New chat in ${ws.name}`}
                    size="icon-sm"
                    onClick={() => onCreateInWorkspace(latestSessionCwd, ws.id)}
                    className="size-6 text-muted-foreground touch-or-compact:size-9 hover:bg-sidebar-accent hover:text-foreground"
                  >
                    <Plus size={12} aria-hidden="true" />
                  </IconButton>
                )}

                {onEditWorkspace !== undefined ||
                (onCreateWorktree !== undefined && latestSessionCwd !== '') ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Workspace menu for ${ws.name}`}
                        className="size-6 text-muted-foreground touch-or-compact:size-9 hover:bg-sidebar-accent hover:text-foreground"
                      >
                        <DotsThree size={14} aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuLabel className="truncate text-ui-xs">{ws.name}</DropdownMenuLabel>

                      {onCreateWorktree !== undefined && latestSessionCwd !== '' ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => onCreateWorktree(ws)}>
                            <GitBranch
                              size={13}
                              className="shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span>New branch worktree…</span>
                          </DropdownMenuItem>
                        </>
                      ) : null}

                      {onEditWorkspace !== undefined ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => onEditWorkspace(ws)}>
                            <PencilSimple
                              size={13}
                              className="shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span>Edit workspace…</span>
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <CollapsibleContent className="mt-0.5 ml-3 border-l border-sidebar-border/60 pl-1.5">
        {visibleSessions.length > 0 ? (
          (() => {
            const visibleIds = new Set(visibleSessions.map((s) => s.id));
            const parentByChild = new Map<string, string>();
            for (const s of visibleSessions) {
              const explicit =
                typeof s.parentSessionId === 'string' && visibleIds.has(s.parentSessionId)
                  ? s.parentSessionId
                  : undefined;
              const virtualParent = coordinationLineage.parentSessionBySessionId.get(s.id);
              const parent =
                explicit ??
                (virtualParent !== undefined && visibleIds.has(virtualParent) ? virtualParent : undefined);
              if (parent !== undefined && parent !== s.id) parentByChild.set(s.id, parent);
            }
            // Break accidental cycles from stale lineage events.
            for (const [child, parent] of parentByChild) {
              let cursor: string | undefined = parent;
              let steps = 0;
              while (cursor !== undefined && steps < 8) {
                if (cursor === child) {
                  parentByChild.delete(child);
                  break;
                }
                cursor = parentByChild.get(cursor);
                steps += 1;
              }
            }
            const childrenByParent = new Map<string, Session[]>();
            const topLevel: Session[] = [];
            for (const s of visibleSessions) {
              const parentId = parentByChild.get(s.id);
              if (parentId !== undefined) {
                const list = childrenByParent.get(parentId) ?? [];
                list.push(s);
                childrenByParent.set(parentId, list);
              } else {
                topLevel.push(s);
              }
            }
            const renderNode = (session: Session, depth: number): ReactNode => {
              const children = childrenByParent.get(session.id) ?? [];
              const coordinationMeta: SessionCoordinationMeta | undefined =
                coordinationLineage.bySessionId.get(session.id);
              return (
                <Fragment key={session.id}>
                  <SessionRowItem
                    session={session}
                    workspace={ws}
                    attentionCount={attentionBySession.get(session.id) ?? 0}
                    selected={session.id === selectedId}
                    inOpenPane={openPaneIds?.has(session.id)}
                    showSubBadge={group.hasMultipleFolders}
                    {...(coordinationMeta !== undefined ? { coordinationMeta } : {})}
                  />
                  {children.length > 0 ? (
                    <li className="list-none">
                      <Overridable
                        id="sidebar.session-children"
                        props={{ session, workspace: ws, children }}
                        fallback={() => (
                          <ul
                            className={
                              depth < 4
                                ? 'mt-0.5 ml-3 space-y-0.5 border-l border-sidebar-border/60 pl-1.5'
                                : 'mt-0.5 space-y-0.5'
                            }
                          >
                            {children.map((child) => renderNode(child, depth + 1))}
                          </ul>
                        )}
                      />
                    </li>
                  ) : null}
                </Fragment>
              );
            };
            return <ul className="space-y-0.5">{topLevel.map((s) => renderNode(s, 0))}</ul>;
          })()
        ) : onCreateInWorkspace !== undefined && view === 'active' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onCreateInWorkspace('', ws.id)}
            className="h-7 w-full justify-start gap-1.5 rounded-md px-2 text-ui-xs font-normal text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground"
          >
            <Plus size={12} aria-hidden="true" />
            <span>New chat</span>
          </Button>
        ) : (
          <div className="px-2 py-1 text-ui-xs text-muted-foreground">No conversations yet</div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
