import type { Session } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  ActionMenuItems,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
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
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  Archive,
  ArrowsInSimple,
  ArrowsOutSimple,
  At,
  Columns,
  DotsThree,
  Export,
  GitBranch,
  PencilSimple,
  SidebarSimple,
  Sparkle,
  Trash,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useAdapterApi, useSessionApi, useSessionSync } from '../hooks/app-context.tsx';
import { mentionSessionInActiveComposer } from '../lib/composer-mention.ts';
import { sessionKnownTitle } from '../sidebar/session-title.ts';
import { setAnimationsEnabled, useAnimationsEnabled } from '../theme/animations.ts';
import { useAction } from './controls/action.ts';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { toggleSessionArchive } from './controls/archive.ts';
import { availability, firstReason, idleAvailability } from './controls/capability.ts';
import { compactionNote } from './controls/compaction-note.ts';
import { ExportDialog, useSessionExport } from './controls/export-control.tsx';
import type { Refusal } from './controls/refusal.tsx';
import { RenameDialog } from './controls/rename-dialog.tsx';
import { usePaneActions } from './pane-actions-context.tsx';
import { SplitCandidateMenuItems } from './split-candidate-items.tsx';
import { SplitCandidateSheet } from './split-candidate-sheet.tsx';
import type { SplitCandidate } from './split-candidates.ts';

interface ConversationActionsMenuProps {
  readonly session: Session;
  /** False inside split-pane cells, where pane setup belongs to the workspace bar. */
  readonly showShellControls?: boolean;
  /** Pane-specific entries are suppressed in the compact workspace bar. */
  readonly includePaneActions?: boolean;
  readonly renameOpen: boolean;
  readonly onRenameOpenChange: (open: boolean) => void;
  readonly isMaximizedPane?: boolean;
  readonly onToggleMaximizePane?: (() => void) | undefined;
  readonly splitCandidates?: readonly SplitCandidate[] | undefined;
  readonly className?: string | undefined;
  /**
   * Where a refusal should be shown. The menu is a dropdown, so a failure must be
   * forwarded to the surface that owns the session (the header bar), never dropped.
   */
  readonly onRefusal?: ((refusal: Refusal | null) => void) | undefined;
  /** Set when the menu is the only way into the side panel. */
  readonly onOpenSidePanel?: (() => void) | undefined;
}

/** Small disabled-aware menu row with a uniform leading icon slot. */
function MenuItem({
  icon,
  label,
  reason = null,
  pending = false,
  dataUi,
  onSelect,
}: {
  icon?: ReactNode;
  label: string;
  reason?: string | null;
  /** The action is in flight: show it working and refuse a second click. */
  pending?: boolean;
  dataUi?: string | undefined;
  onSelect: () => void;
}) {
  const disabled = reason !== null || pending;
  return (
    <DropdownMenuItem
      disabled={disabled}
      title={reason ?? undefined}
      data-ui={dataUi}
      onSelect={() => {
        if (!disabled) onSelect();
      }}
    >
      <span
        className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
        aria-hidden="true"
      >
        {pending ? <Spinner size={13} /> : (icon ?? null)}
      </span>
      <span className="min-w-0 flex-1 truncate">{pending ? `${label}…` : label}</span>
    </DropdownMenuItem>
  );
}

export const ConversationActionsMenu = defineSurface('thread.actionsMenu', ConversationActionsMenuView);

/**
 * Conversation lifecycle actions shared by the single-session header and the
 * compact split-pane bar, so mobile keeps one top chrome without losing rename,
 * fork, compaction, export, archive, or delete.
 */
function ConversationActionsMenuView({
  session,
  showShellControls = true,
  includePaneActions = true,
  renameOpen,
  onRenameOpenChange,
  isMaximizedPane = false,
  onToggleMaximizePane,
  splitCandidates,
  className,
  onRefusal,
  onOpenSidePanel,
}: ConversationActionsMenuProps) {
  const { onCreateNamedPane, onOpenInPane, onDeleteSession } = usePaneActions();
  const compact = useCompactViewport();
  const client = useSessionApi();
  const adapterApi = useAdapterApi();
  const { upsertSession } = useSessionSync();
  const toast = useToast();
  const { adapter } = useAdapterInfo(adapterApi, session.adapterId);
  const animationsEnabled = useAnimationsEnabled();
  const [splitSheetOpen, setSplitSheetOpen] = useState(false);
  // One instance PER action: sharing one made clicking Fork or Archive spin the
  // "Compact history…" row, because they all read the same `pending`.
  const forkAction = useAction();
  const compactAction = useAction();
  const archiveAction = useAction();
  const exp = useSessionExport(client, session.id);

  useEffect(() => {
    if (forkAction.note !== null) toast.push(forkAction.note, forkAction.noteVariant);
  }, [forkAction.note, forkAction.noteVariant, toast]);
  useEffect(() => {
    if (compactAction.note !== null) toast.push(compactAction.note, compactAction.noteVariant);
  }, [compactAction.note, compactAction.noteVariant, toast]);
  useEffect(() => {
    if (archiveAction.note !== null) toast.push(archiveAction.note, archiveAction.noteVariant);
  }, [archiveAction.note, archiveAction.noteVariant, toast]);

  // Fork/compact/archive/export failures are data, not exceptions: forward them so
  // the header can render why nothing happened.
  const refusal = forkAction.refusal ?? compactAction.refusal ?? archiveAction.refusal ?? exp.refusal;
  useEffect(() => {
    onRefusal?.(refusal);
  }, [onRefusal, refusal]);

  const idle = idleAvailability(session.state);
  const forkReason =
    availability(adapter, 'fork').reason ??
    (session.nativeId === null
      ? 'No native id yet — run one turn first: a fork branches a conversation that exists.'
      : null);
  const compactReason = firstReason(availability(adapter, 'compact'), idle);
  const archived = session.archived === true;

  const fork = (): void => {
    forkAction.run(async () => {
      const created = await client.fork(session.id, {});
      upsertSession(created);
      return `Forked into ${created.id}.`;
    });
  };

  const compactHistory = (): void => {
    compactAction.run(async () => compactionNote(await client.compact(session.id)));
  };

  const archive = (): void => {
    archiveAction.run(async () => {
      const toggled = await toggleSessionArchive(client, session);
      upsertSession(toggled.session);
      return toggled.note;
    });
  };

  const effectiveCreateNamedPane = showShellControls && includePaneActions ? onCreateNamedPane : undefined;
  const effectiveSplitWithSession = showShellControls && includePaneActions ? onOpenInPane : undefined;
  const effectiveToggleMaximize = !showShellControls && includePaneActions ? onToggleMaximizePane : undefined;

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Conversation actions"
                data-ui="conversation-actions-trigger"
                className={cn(
                  'rounded-lg px-0 text-muted-foreground hover:text-foreground',
                  showShellControls ? 'size-7' : 'size-6',
                  className,
                )}
              >
                <DotsThree size={15} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>Conversation &amp; pane actions</TooltipContent>
        </Tooltip>
        <DropdownMenuPortal>
          <DropdownMenuContent
            align="end"
            padding="roomy"
            className={cn('overflow-y-auto overscroll-contain', compact ? 'w-64' : 'popover-max-w-sm')}
          >
            {onOpenSidePanel === undefined ? null : (
              <MenuItem
                icon={<SidebarSimple size={13} className="-scale-x-100" />}
                label="Side panel"
                dataUi="conversation-side-panel"
                onSelect={onOpenSidePanel}
              />
            )}
            <MenuItem
              icon={<PencilSimple size={13} />}
              label="Rename…"
              onSelect={() => onRenameOpenChange(true)}
            />
            <MenuItem
              icon={<At size={13} />}
              label="Mention in active session"
              dataUi="conversation-mention-in-active"
              onSelect={() => mentionSessionInActiveComposer(session, sessionKnownTitle(session))}
            />
            {effectiveToggleMaximize !== undefined ||
            (showShellControls && effectiveCreateNamedPane !== undefined) ||
            (showShellControls &&
              effectiveSplitWithSession !== undefined &&
              splitCandidates !== undefined &&
              splitCandidates.length > 0) ? (
              <>
                <DropdownMenuSeparator />
                {effectiveToggleMaximize !== undefined ? (
                  <MenuItem
                    icon={isMaximizedPane ? <ArrowsInSimple size={13} /> : <ArrowsOutSimple size={13} />}
                    label={isMaximizedPane ? 'Restore split panes' : 'Expand pane fullscreen'}
                    dataUi="pane-fullscreen-toggle"
                    onSelect={effectiveToggleMaximize}
                  />
                ) : null}
                {showShellControls && effectiveCreateNamedPane !== undefined ? (
                  <MenuItem
                    icon={<Columns size={13} />}
                    label="New pane…"
                    dataUi="new-pane-trigger"
                    onSelect={effectiveCreateNamedPane}
                  />
                ) : null}
                {showShellControls &&
                effectiveSplitWithSession !== undefined &&
                splitCandidates !== undefined &&
                splitCandidates.length > 0 ? (
                  compact ? (
                    <MenuItem
                      icon={<Columns size={13} />}
                      label="Add to pane…"
                      dataUi="split-pane-trigger"
                      onSelect={() => setSplitSheetOpen(true)}
                    />
                  ) : (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger data-ui="split-pane-trigger">
                        <span
                          className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                          aria-hidden="true"
                        >
                          <Columns size={13} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">Add to pane…</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuPortal>
                        <DropdownMenuSubContent className="w-60 overflow-y-auto overscroll-contain">
                          <SplitCandidateMenuItems
                            candidates={splitCandidates}
                            onSelect={effectiveSplitWithSession}
                          />
                        </DropdownMenuSubContent>
                      </DropdownMenuPortal>
                    </DropdownMenuSub>
                  )
                ) : null}
              </>
            ) : null}
            <DropdownMenuSeparator />
            <MenuItem
              icon={<GitBranch size={13} />}
              label="Fork conversation"
              reason={forkReason}
              pending={forkAction.pending}
              onSelect={fork}
            />
            <MenuItem
              icon={<Sparkle size={13} />}
              label="Compact history"
              reason={compactReason}
              pending={compactAction.pending}
              onSelect={compactHistory}
            />
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              data-ui="menu-animations-toggle"
              checked={animationsEnabled}
              onCheckedChange={setAnimationsEnabled}
              onSelect={(event) => event.preventDefault()}
            >
              Animations
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {compact ? (
              <>
                <DropdownMenuLabel className="text-ui-xs text-muted-foreground">Export…</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => exp.load('json')}>
                  <span>JSON…</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => exp.load('markdown')}>
                  <span>Markdown…</span>
                </DropdownMenuItem>
              </>
            ) : (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <span
                    className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                    aria-hidden="true"
                  >
                    <Export size={13} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">Export…</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuSubContent className="w-40">
                    <DropdownMenuItem onSelect={() => exp.load('json')}>
                      <span>JSON…</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => exp.load('markdown')}>
                      <span>Markdown…</span>
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              </DropdownMenuSub>
            )}
            <MenuItem
              icon={<Archive size={13} />}
              label={archived ? 'Restore to active' : 'Archive'}
              reason={null}
              pending={archiveAction.pending}
              onSelect={archive}
            />
            {onDeleteSession !== undefined ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => onDeleteSession(session)}>
                  <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                    <Trash size={13} />
                  </span>
                  <span className="truncate">Delete…</span>
                </DropdownMenuItem>
              </>
            ) : null}
            <ActionMenuItems
              location="thread.header.menu"
              scope={{
                workspaceId: session.workspaceId,
                sessionId: session.id,
                surface: 'thread.header',
              }}
            />
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
      <RenameDialog
        key={session.id}
        client={client}
        session={session}
        open={renameOpen}
        onOpenChange={onRenameOpenChange}
      />
      <ExportDialog
        session={session}
        format={exp.format}
        text={exp.text}
        open={exp.open}
        onOpenChange={exp.setOpen}
        onCopy={exp.copy}
      />
      {splitCandidates !== undefined && effectiveSplitWithSession !== undefined ? (
        <SplitCandidateSheet
          open={splitSheetOpen}
          onOpenChange={setSplitSheetOpen}
          candidates={splitCandidates}
          onSelect={effectiveSplitWithSession}
        />
      ) : null}
    </>
  );
}
