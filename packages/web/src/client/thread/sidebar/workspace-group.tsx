import {
  CaretRight,
  DotsThree,
  FolderSimple,
  Folders,
  GitBranch,
  PencilSimple,
  Plus,
} from '@phosphor-icons/react';
import { IconButton } from '@/components/icon-button.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { cn } from '@/lib/utils.ts';
import type { Session, Workspace } from '../../../shared/api.ts';
import { normalizeCwdKey, type WorkspaceGroup } from '../workspace-grouping.ts';
import type { WorkspaceTone } from '../workspace-tone.ts';
import { type DraggedSessionPayload, hasDraggedSessionType, readDraggedSession } from './session-drag.ts';
import { SessionRowItem } from './session-row.tsx';

interface WorkspaceGroupSectionProps {
  readonly group: WorkspaceGroup;
  readonly workspaces: readonly Workspace[];
  readonly tone: WorkspaceTone;
  readonly view: 'active' | 'archived';
  readonly activeSubKey: string;
  readonly selectedId: string | null;
  readonly attentionBySession: ReadonlyMap<string, number>;
  readonly draggingSession?: DraggedSessionPayload | null | undefined;
  readonly isDropTarget?: boolean | undefined;
  readonly onSubFilterChange: (workspaceId: string, nextSubKey: string) => void;
  readonly onSelect: (sessionId: string) => void;
  readonly onNavigated?: (() => void) | undefined;
  readonly onCreateInWorkspace?: ((cwd: string, workspaceId: string) => void) | undefined;
  readonly onEditWorkspace?: ((workspace: Workspace) => void) | undefined;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
  readonly onMergeIntoWorkspace?:
    | ((sourceWorkspace: Workspace, targetWorkspaceId: string) => void)
    | undefined;
  readonly onRenameSession?: ((session: Session) => void) | undefined;
  readonly onArchiveSession?: ((session: Session) => void) | undefined;
  readonly onDeleteSession?: ((session: Session) => void) | undefined;
  readonly onMoveSessionToWorkspace?: ((sessionId: string, targetWorkspaceId: string) => void) | undefined;
  readonly onSessionDragStart?: ((payload: DraggedSessionPayload) => void) | undefined;
  readonly onSessionDragEnd?: (() => void) | undefined;
  readonly onDragOverWorkspace?: ((workspaceId: string) => void) | undefined;
  readonly onDragLeaveWorkspace?: ((workspaceId: string) => void) | undefined;
  readonly onDropSessionOnWorkspace?:
    | ((workspaceId: string, payload: DraggedSessionPayload) => void)
    | undefined;
}

export function WorkspaceGroupSection({
  group,
  workspaces,
  tone,
  view,
  activeSubKey,
  selectedId,
  attentionBySession,
  draggingSession,
  isDropTarget = false,
  onSubFilterChange,
  onSelect,
  onNavigated,
  onCreateInWorkspace,
  onEditWorkspace,
  onCreateWorktree,
  onMergeIntoWorkspace,
  onRenameSession,
  onArchiveSession,
  onDeleteSession,
  onMoveSessionToWorkspace,
  onSessionDragStart,
  onSessionDragEnd,
  onDragOverWorkspace,
  onDragLeaveWorkspace,
  onDropSessionOnWorkspace,
}: WorkspaceGroupSectionProps) {
  const ws = group.workspace;
  const hasGitRepo = group.subworkspaces.some(
    (bucket) => bucket.subworkspace.repoRoot !== undefined || bucket.subworkspace.branch !== undefined,
  );
  const singleSub =
    !group.hasMultipleSubworkspaces && group.subworkspaces.length === 1
      ? group.subworkspaces[0]?.subworkspace
      : undefined;

  const activeSub = group.subworkspaces.find(
    (bucket) => normalizeCwdKey(bucket.subworkspace.cwd) === activeSubKey,
  );
  const visibleSessions = activeSub ? activeSub.sessions : group.allSessions;
  const quickCreateCwd = activeSub ? activeSub.subworkspace.cwd : ws.cwd;
  const quickCreateLabel = activeSub ? activeSub.subworkspace.name : ws.name;
  const otherTargets = workspaces.filter((candidate) => candidate.id !== ws.id);

  const canAcceptDrop = (dataTransfer: DataTransfer | null | undefined): boolean => {
    if (onDropSessionOnWorkspace === undefined) return false;
    if (draggingSession !== undefined && draggingSession !== null) {
      return draggingSession.sourceWorkspaceId !== ws.id;
    }
    return hasDraggedSessionType(dataTransfer);
  };
  const isDropAvailable = draggingSession != null && draggingSession.sourceWorkspaceId !== ws.id;

  return (
    <Collapsible
      defaultOpen={true}
      data-workspace-id={ws.id}
      data-drop-target={isDropTarget ? 'true' : undefined}
      onDragEnter={(event) => {
        if (!canAcceptDrop(event.dataTransfer)) return;
        event.preventDefault();
        onDragOverWorkspace?.(ws.id);
      }}
      onDragOver={(event) => {
        if (!canAcceptDrop(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        onDragOverWorkspace?.(ws.id);
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        onDragLeaveWorkspace?.(ws.id);
      }}
      onDrop={(event) => {
        if (onDropSessionOnWorkspace === undefined) return;
        const payload = readDraggedSession(event.dataTransfer) ?? draggingSession ?? null;
        if (!payload || payload.sourceWorkspaceId === ws.id) return;
        event.preventDefault();
        onDropSessionOnWorkspace(ws.id, payload);
      }}
      style={{ backgroundColor: tone.bg, borderColor: tone.border }}
      className={cn(
        'group/ws mb-2.5 rounded-xl border p-1.5 transition-all last:mb-0',
        isDropTarget ? 'ring-2 ring-primary/70 ring-offset-1 ring-offset-sidebar' : '',
        isDropAvailable && !isDropTarget ? 'border-dashed' : '',
      )}
    >
      <div
        title={(ws.folders?.length ? ws.folders : [ws.cwd]).join('\n')}
        className="flex items-center justify-between gap-1 px-1 py-0.5"
      >
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left text-ui-xs font-semibold tracking-tight text-foreground transition-colors [&[data-state=open]>svg:first-child]:rotate-90">
          <CaretRight
            size={10}
            weight="bold"
            className="shrink-0 text-muted-foreground transition-transform"
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">{ws.name}</span>
          {singleSub?.branch ? (
            <span className="hidden items-center gap-0.5 font-mono text-[10px] font-normal text-muted-foreground xl:inline-flex">
              <GitBranch size={10} aria-hidden="true" />
              <span className="max-w-16 truncate">{singleSub.branch}</span>
            </span>
          ) : null}
        </CollapsibleTrigger>

        <div className="flex shrink-0 items-center gap-0.5">
          {isDropTarget ? (
            <span className="rounded bg-primary/15 px-1.5 py-0.5 text-ui-2xs font-medium text-primary">
              Drop here
            </span>
          ) : (
            <span className="px-1 font-mono text-ui-2xs text-muted-foreground">{group.totalCount}</span>
          )}

          {onCreateInWorkspace === undefined || view !== 'active' ? null : (
            <IconButton
              label={`New chat in ${quickCreateLabel}`}
              size="icon-sm"
              onClick={() => onCreateInWorkspace(quickCreateCwd, ws.id)}
              className="size-5 text-muted-foreground hover:bg-black/5 hover:text-foreground dark:hover:bg-white/5"
            >
              <Plus size={11} weight="bold" aria-hidden="true" />
            </IconButton>
          )}

          {onEditWorkspace !== undefined ||
          onCreateWorktree !== undefined ||
          (ws.isAuto && onMergeIntoWorkspace !== undefined && otherTargets.length > 0) ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Workspace menu for ${ws.name}`}
                  className="size-5 text-muted-foreground hover:bg-black/5 hover:text-foreground dark:hover:bg-white/5"
                >
                  <DotsThree size={13} weight="bold" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel className="truncate text-ui-xs">{ws.name}</DropdownMenuLabel>
                {onCreateInWorkspace !== undefined && group.subworkspaces.length > 1 ? (
                  <>
                    <DropdownMenuSeparator />
                    {group.subworkspaces.map((bucket) => (
                      <DropdownMenuItem
                        key={bucket.key}
                        onSelect={() => onCreateInWorkspace(bucket.subworkspace.cwd, ws.id)}
                      >
                        {bucket.subworkspace.kind === 'worktree' || bucket.subworkspace.branch ? (
                          <GitBranch
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        ) : (
                          <FolderSimple
                            size={13}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">
                          New chat in {bucket.subworkspace.name}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </>
                ) : null}

                {onCreateWorktree !== undefined && hasGitRepo ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onCreateWorktree(ws)}>
                      <GitBranch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>New branch worktree…</span>
                    </DropdownMenuItem>
                  </>
                ) : null}

                {ws.isAuto && onMergeIntoWorkspace !== undefined && otherTargets.length > 0 ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-ui-2xs font-normal text-muted-foreground">
                      Group folder into…
                    </DropdownMenuLabel>
                    {otherTargets.map((target) => (
                      <DropdownMenuItem key={target.id} onSelect={() => onMergeIntoWorkspace(ws, target.id)}>
                        <Folders size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="truncate">{target.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </>
                ) : null}

                {onEditWorkspace !== undefined ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => onEditWorkspace(ws)}>
                      <PencilSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span>Edit workspace…</span>
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      <CollapsibleContent className="mt-1 space-y-1">
        {group.hasMultipleSubworkspaces ? (
          <div className="px-0.5">
            <Select
              aria-label={`${ws.name} folder filter`}
              value={activeSubKey}
              onValueChange={(next) => onSubFilterChange(ws.id, next)}
              className="h-7 min-h-7 rounded-md border-black/10 bg-background/60 py-0.5 pr-2 pl-2 text-ui-xs shadow-none dark:border-white/10"
            >
              <SelectItem value="">All folders &amp; worktrees</SelectItem>
              {group.subworkspaces.map((bucket) => {
                const sub = bucket.subworkspace;
                const key = normalizeCwdKey(sub.cwd);
                const suffix = sub.kind === 'worktree' ? ' (worktree)' : sub.branch ? ` (${sub.branch})` : '';
                const count = bucket.sessions.length > 0 ? ` · ${bucket.sessions.length}` : '';
                return (
                  <SelectItem key={bucket.key} value={key} title={sub.cwd}>
                    {sub.name}
                    {suffix}
                    {count}
                  </SelectItem>
                );
              })}
            </Select>
          </div>
        ) : null}

        {visibleSessions.length > 0 ? (
          <ul className="space-y-0.5">
            {visibleSessions.map((session) => (
              <SessionRowItem
                key={session.id}
                session={session}
                workspace={ws}
                workspaces={workspaces}
                attentionCount={attentionBySession.get(session.id) ?? 0}
                selected={session.id === selectedId}
                showSubBadge={group.hasMultipleSubworkspaces && activeSubKey === ''}
                isDragging={draggingSession?.sessionId === session.id}
                tone={tone}
                onSelect={onSelect}
                onNavigated={onNavigated}
                onRenameSession={onRenameSession}
                onArchiveSession={onArchiveSession}
                onDeleteSession={onDeleteSession}
                onMoveSessionToWorkspace={onMoveSessionToWorkspace}
                onSessionDragStart={onSessionDragStart}
                onSessionDragEnd={onSessionDragEnd}
              />
            ))}
          </ul>
        ) : (
          <div className="rounded-lg border border-dashed border-border/70 bg-background/50 px-2.5 py-2 text-center text-ui-xs text-muted-foreground">
            No conversations yet
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
