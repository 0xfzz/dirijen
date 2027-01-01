import type { Session, Workspace } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  defineSurface,
  IconButton,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, Plus } from '@phosphor-icons/react';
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
import { WorkspaceMenu } from './workspace-menu.tsx';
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

interface SessionChildrenProps {
  readonly session: Session;
  readonly workspace: Workspace;
  readonly depth: number;
  readonly renderChild: (session: Session, depth: number) => ReactNode;
  /** The sessions spawned by `session`. */
  readonly children: readonly Session[];
}

/** Past this depth children keep their order but stop indenting. */
const MAX_INDENT_DEPTH = 4;

/**
 * One child's piece of the tree: an elbow into its row, and the line carrying on
 * to the next sibling. Depth is already in the list nesting, so both are hidden
 * from assistive tech.
 */
function TreeElbow({ first, last }: { readonly first: boolean; readonly last: boolean }) {
  return (
    // The strokes are solid and fade as one group, so where they overlap they do not darken.
    // Only the first child reaches up, across the gap below the parent row.
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute bottom-0 left-0 w-2 opacity-70',
        first ? '-top-0.5' : 'top-0',
      )}
    >
      <span
        aria-hidden="true"
        data-ui="session-tree-elbow"
        className="absolute top-0 left-0 h-5.5 w-2 rounded-bl-md border-b border-l border-muted-foreground touch-or-compact:h-7 max-compact:h-7.5"
      />
      {last ? null : (
        <span
          aria-hidden="true"
          data-ui="session-tree-rail"
          className="absolute inset-y-0 left-0 border-l border-muted-foreground"
        />
      )}
    </span>
  );
}

function SessionChildren({ depth, renderChild, children }: SessionChildrenProps) {
  const indented = depth < MAX_INDENT_DEPTH;
  return (
    <ul className={indented ? 'mt-0.5 ml-4' : 'mt-0.5'}>
      {children.map((child, index) => (
        <li key={child.id} className={cn('relative list-none pt-0.5 first:pt-0', indented ? 'pl-2.5' : '')}>
          {indented ? <TreeElbow first={index === 0} last={index === children.length - 1} /> : null}
          <ul>{renderChild(child, depth + 1)}</ul>
        </li>
      ))}
    </ul>
  );
}

const SessionChildrenSurface = defineSurface('sidebar.session-children', SessionChildren);

export const WorkspaceGroupSection = defineSurface('sidebar.workspaceGroup', WorkspaceGroupSectionView);

function WorkspaceGroupSectionView({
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
  const newChatAvailable = onCreateInWorkspace !== undefined && view === 'active';
  const worktreeAvailable = onCreateWorktree !== undefined && latestSessionCwd !== '';
  const hasMenu = newChatAvailable || worktreeAvailable || onEditWorkspace !== undefined;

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
      <div className="group/ws-header relative flex h-6 items-center justify-between gap-1 rounded-md px-1 select-none transition-colors hover:bg-sidebar-accent/40 max-compact:px-2">
        <CollapsibleTrigger
          variant="row"
          className="group/ws-trigger h-6 min-h-0 min-w-0 flex-1 gap-1 px-1 py-0 hover:bg-transparent touch-or-compact:h-11 touch-or-compact:min-h-11"
        >
          <CaretRight
            size={12}
            className="shrink-0 text-muted-foreground/65 transition-transform duration-(--duration-fast) group-data-[state=open]/ws-trigger:rotate-90 max-compact:hidden"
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
              <span className="min-w-0 truncate text-ui-xs font-normal text-muted-foreground max-compact:font-semibold">
                {ws.name}
              </span>
            }
          />
          <span className="hidden min-w-0 flex-1 text-left text-ui-xs tabular-nums text-muted-foreground max-compact:block">
            {`· ${group.totalCount}`}
          </span>
        </CollapsibleTrigger>

        {isDropTarget ? (
          <Badge variant="info-subtle" size="sm" className="shrink-0">
            Drop here
          </Badge>
        ) : (
          <div className="relative flex h-6 shrink-0 items-center justify-end touch-or-compact:h-11">
            {hasMenu ? (
              <div className="flex items-center gap-0.5">
                {onCreateInWorkspace === undefined || view !== 'active' ? null : (
                  <IconButton
                    label={`New chat in ${ws.name}`}
                    size="icon-xs"
                    responsiveTouch
                    onClick={() => onCreateInWorkspace(latestSessionCwd, ws.id)}
                    className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                  >
                    <Plus size={12} aria-hidden="true" />
                  </IconButton>
                )}

                {hasMenu ? (
                  <WorkspaceMenu
                    workspace={ws}
                    newChatCwd={latestSessionCwd}
                    onNewChat={
                      newChatAvailable ? () => onCreateInWorkspace(latestSessionCwd, ws.id) : undefined
                    }
                    onCreateWorktree={onCreateWorktree}
                    onEditWorkspace={onEditWorkspace}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <CollapsibleContent className="mt-3 max-compact:mt-2">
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
                      <SessionChildrenSurface
                        session={session}
                        workspace={ws}
                        depth={depth}
                        renderChild={renderNode}
                      >
                        {children}
                      </SessionChildrenSurface>
                    </li>
                  ) : null}
                </Fragment>
              );
            };
            return (
              <ul className="space-y-1 max-compact:space-y-0">{topLevel.map((s) => renderNode(s, 0))}</ul>
            );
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
