import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import {
  Button,
  defineSurface,
  IconButton,
  Slot,
  StatusBadge,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsInSimple, ArrowsOutSimple, CaretLeft, List, SidebarSimple, X } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import { modKeyLabel } from '../../lib/platform.ts';
import { PanelLauncher } from '../../panels/panel-launcher.tsx';
import type { RightPanelId } from '../../panels/panel-pins.ts';
import { PhoneSessionTitle } from '../../shell/phone-session-title.tsx';
import { usePhoneViewport } from '../../shell/use-phone-viewport.ts';
import { HeaderFolderBranch } from '../../transcript/header-folder-branch.tsx';
import type { Refusal } from '../controls/refusal.tsx';
import { ConversationActionsMenu } from '../conversation-actions-menu.tsx';
import type { SplitCandidate } from '../split-candidates.ts';

export const ThreadNavigationToggle = defineSurface('thread.navToggle', ThreadNavigationToggleView);

function ThreadNavigationToggleView({
  sessionsOpen,
  onToggleSessions,
}: {
  readonly sessionsOpen: boolean;
  readonly onToggleSessions: (() => void) | undefined;
}) {
  // On a phone the session list is its own page, so this is "back", not a drawer button.
  const phone = usePhoneViewport();
  if (onToggleSessions === undefined) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={sessionsOpen ? 'Hide conversations' : 'Show conversations'}
          aria-pressed={sessionsOpen}
          onClick={onToggleSessions}
          className={cn(
            'size-7 shrink-0 rounded-md touch-or-compact:order-first touch-or-compact:size-11',
            // With the sidebar open its own header carries the toggle.
            sessionsOpen && 'hidden',
            sessionsOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {phone ? (
            <CaretLeft size={20} aria-hidden="true" />
          ) : (
            <>
              <SidebarSimple size={15} aria-hidden="true" className="touch-or-compact:hidden" />
              <List size={18} aria-hidden="true" className="hidden touch-or-compact:block" />
            </>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {sessionsOpen ? `Hide conversations (${modKeyLabel()}B)` : `Show conversations (${modKeyLabel()}B)`}
      </TooltipContent>
    </Tooltip>
  );
}

function ThreadPaneNumberBadge({
  paneNumber,
  isFocusedPane,
}: {
  readonly paneNumber: number;
  readonly isFocusedPane: boolean;
}) {
  return (
    <span
      data-ui="pane-number-badge"
      title={`Pane ${paneNumber} (Alt+${paneNumber})`}
      className={cn(
        'inline-flex h-4 shrink-0 items-center justify-center rounded-sm bg-secondary px-2 font-normal text-ui-xs',
        isFocusedPane ? 'text-foreground' : 'text-subtle-foreground',
      )}
    >
      {paneNumber}
    </span>
  );
}

function ThreadTitleHeading({
  title,
  isSplitCell,
  isFocusedPane,
  onRenameOpenChange,
}: {
  readonly title: string;
  readonly isSplitCell: boolean;
  readonly isFocusedPane: boolean;
  readonly onRenameOpenChange: (open: boolean) => void;
}) {
  if (isSplitCell) {
    return (
      <h2
        className={cn(
          'm-0 flex min-w-0 flex-initial items-center overflow-hidden @[560px]/thread:max-w-3/5',
          'type-control-compact',
        )}
      >
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => onRenameOpenChange(true)}
          title="Rename conversation"
          className={cn(
            'h-6 min-h-0 min-w-0 max-w-full shrink overflow-hidden justify-start rounded-md px-0 py-0 text-left hover:bg-muted/60 text-ui-xs touch-or-compact:h-11',
            isFocusedPane ? 'font-semibold text-foreground' : 'font-normal text-muted-foreground',
          )}
        >
          <span className="truncate">{title}</span>
        </Button>
      </h2>
    );
  }
  return (
    <h1
      className={cn(
        'm-0 flex min-w-0 flex-initial items-center overflow-hidden @[560px]/thread:max-w-3/5',
        'type-control touch-or-compact:text-ui-lg',
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => onRenameOpenChange(true)}
        title="Rename conversation"
        className="h-6 min-h-0 min-w-0 max-w-full shrink overflow-hidden justify-start rounded-md px-0 py-0 text-left hover:bg-muted/60 text-ui-sm font-semibold text-foreground touch-or-compact:h-11 touch-or-compact:text-ui-md"
      >
        <span className="truncate">{title}</span>
      </Button>
    </h1>
  );
}

interface ThreadHeaderTitleProps {
  readonly session: Session | undefined;
  readonly title: string;
  readonly paneNumber: number | undefined;
  readonly isSplitCell: boolean;
  readonly isFocusedPane: boolean;
  readonly compactSplitCell: boolean;
  /** Shell-level compact viewport: the header names the folder and branch as plain text. */
  readonly compact?: boolean;
  /** Phone header: a short bar with the title over the folder line. */
  readonly phone?: boolean;
  readonly onRenameOpenChange: (open: boolean) => void;
  readonly gitContext: SessionGitContext | null | undefined;
}

export const ThreadHeaderTitle = defineSurface('thread.title', ThreadHeaderTitleView);

function ThreadHeaderTitleView(props: ThreadHeaderTitleProps) {
  const { session, isSplitCell } = props;
  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 items-center',
        props.phone === true && !isSplitCell ? null : 'overflow-hidden',
        isSplitCell ? 'gap-2' : 'gap-2 pl-0.5',
      )}
    >
      {session === undefined ? (
        <NewChatTitle />
      ) : props.phone === true && !isSplitCell ? (
        <PhoneSessionTitle {...props} session={session} />
      ) : (
        <SessionHeaderTitle {...props} session={session} />
      )}
    </div>
  );
}

function NewChatTitle() {
  return (
    <h1 className="m-0 min-w-0 flex-1 truncate text-muted-foreground type-control touch-or-compact:font-semibold touch-or-compact:text-ui-md touch-or-compact:text-foreground">
      New chat
    </h1>
  );
}

function SessionHeaderTitle({
  session,
  title,
  paneNumber,
  isSplitCell,
  isFocusedPane,
  compactSplitCell,
  compact = false,
  onRenameOpenChange,
  gitContext,
}: ThreadHeaderTitleProps & { readonly session: Session }) {
  return (
    <>
      {paneNumber !== undefined && isSplitCell ? (
        <ThreadPaneNumberBadge paneNumber={paneNumber} isFocusedPane={isFocusedPane} />
      ) : null}
      <HarnessGlyph
        adapterId={session.adapterId}
        size={isSplitCell ? 13.5 : compact ? 18 : 15}
        className="shrink-0"
      />
      <div className="flex min-w-0 flex-1 flex-col justify-center @[520px]/thread:flex-row @[520px]/thread:items-center @[520px]/thread:justify-start @[520px]/thread:gap-2">
        <ThreadTitleHeading
          title={title}
          isSplitCell={isSplitCell}
          isFocusedPane={isFocusedPane}
          onRenameOpenChange={onRenameOpenChange}
        />
        {compactSplitCell ? null : (
          <div className="flex min-w-0 items-center gap-2 overflow-hidden">
            <HeaderFolderBranch
              session={session}
              gitContext={gitContext}
              plain={isSplitCell || compact}
              className={cn('min-w-0 overflow-hidden', isSplitCell && 'hidden @[460px]/thread:flex')}
            />
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The header's single attention pill. A counted waiting request wins; a blocked
 * session with no counted request still reads "Needs you" so the state stays visible.
 * Compact bars keep the title width and show only the amber count.
 */
function HeaderAttentionPill({
  waitingCount,
  blocked,
  compact,
  onJumpToAttention,
}: {
  readonly waitingCount: number;
  readonly blocked: boolean;
  readonly compact: boolean;
  readonly onJumpToAttention: (() => void) | undefined;
}) {
  const count = waitingCount > 0 ? waitingCount : blocked ? 1 : 0;
  if (count <= 0) return null;
  const label = compact ? `! ${count}` : 'Needs you';
  const requests = count === 1 ? '1 request is' : `${count} requests are`;
  const badge = (
    <StatusBadge tone="warning" size="sm" showGlyph={!compact} className="shrink-0">
      {label}
    </StatusBadge>
  );
  if (onJumpToAttention === undefined) {
    return (
      <span
        data-ui="header-waiting"
        title={`${requests} waiting for your answer`}
        className="touch-or-compact:order-2"
      >
        {badge}
      </span>
    );
  }
  // The button keeps a 44px touch target on compact; the amber badge is the visible control.
  return (
    <Button
      type="button"
      variant="ghost"
      size="pill-status"
      data-ui="header-waiting"
      onClick={onJumpToAttention}
      aria-label={`${requests} waiting for your answer. Jump to it`}
      className="touch-or-compact:order-2"
    >
      {badge}
    </Button>
  );
}

export const ThreadHeaderActions = defineSurface('thread.actions', ThreadHeaderActionsView);

function ThreadHeaderActionsView({
  session,
  title,
  busy,
  waitingCount,
  coordinationPill,
  showShellControls,
  isSplitCell,
  compactSplitCell,
  isMaximizedPane,
  compact,
  phone = false,
  activePanel,
  effectiveToggleMaximize,
  effectiveClosePane,
  renameOpen,
  onRenameOpenChange,
  splitCandidates,
  onConversationRefusal,
  onTogglePanel,
  onJumpToAttention,
}: {
  readonly session: Session | undefined;
  readonly title: string;
  readonly busy: boolean;
  readonly waitingCount: number;
  readonly coordinationPill: ReactNode;
  readonly showShellControls: boolean;
  readonly isSplitCell: boolean;
  readonly compactSplitCell: boolean;
  readonly isMaximizedPane: boolean;
  readonly compact: boolean;
  readonly phone?: boolean;
  readonly activePanel: RightPanelId | null;
  readonly effectiveToggleMaximize: (() => void) | undefined;
  readonly effectiveClosePane: (() => void) | undefined;
  readonly renameOpen: boolean;
  readonly onRenameOpenChange: (open: boolean) => void;
  readonly splitCandidates: readonly SplitCandidate[] | undefined;
  readonly onConversationRefusal: ((refusal: Refusal | null) => void) | undefined;
  readonly onTogglePanel: ((panel: RightPanelId) => void) | undefined;
  readonly onJumpToAttention: (() => void) | undefined;
}) {
  // A narrow bar has room for one status pill; a waiting request outranks the agent count.
  const agentsPill = compact && waitingCount > 0 ? null : coordinationPill;
  // A phone header keeps one ⋯: the side panel moves inside it.
  const menuHoldsPanel = phone && showShellControls && session !== undefined;
  return (
    <div className="flex shrink-0 items-center gap-1">
      {agentsPill ?? null}
      <Slot
        id="thread.header.coordination"
        context={{ session, title, busy, waitingCount }}
        className="flex items-center gap-1"
      />
      <Slot
        id="thread.header.right"
        context={{ session, title, busy, waitingCount }}
        className="flex items-center gap-1"
      />
      <HeaderAttentionPill
        waitingCount={waitingCount}
        blocked={session?.state === 'blocked'}
        compact={compact}
        onJumpToAttention={onJumpToAttention}
      />

      <PaneFocusControls
        isSplitCell={isSplitCell}
        compactSplitCell={compactSplitCell}
        isMaximizedPane={isMaximizedPane}
        effectiveToggleMaximize={effectiveToggleMaximize}
      />

      {session === undefined ? null : (
        <ConversationActionsMenu
          key={session.id}
          session={session}
          showShellControls={showShellControls}
          renameOpen={renameOpen}
          onRenameOpenChange={onRenameOpenChange}
          isMaximizedPane={isMaximizedPane}
          onToggleMaximizePane={effectiveToggleMaximize}
          splitCandidates={splitCandidates}
          onRefusal={onConversationRefusal}
          onOpenSidePanel={
            menuHoldsPanel && onTogglePanel !== undefined
              ? () => onTogglePanel(activePanel ?? 'overview')
              : undefined
          }
          className={
            isSplitCell
              ? 'size-6 touch-or-compact:size-11'
              : cn(
                  'size-7 touch-or-compact:size-11',
                  // As the only header control on a phone, ⋯ takes the far edge.
                  menuHoldsPanel ? 'touch-or-compact:order-3' : 'touch-or-compact:order-1',
                )
          }
        />
      )}

      {showShellControls && onTogglePanel !== undefined && !menuHoldsPanel ? (
        <div className="flex touch-or-compact:order-3 touch-or-compact:[&_button]:size-11">
          <PanelLauncher
            hasSession={session !== undefined}
            activePanel={activePanel}
            waitingCount={waitingCount}
            compact={compact}
            onToggle={onTogglePanel}
          />
        </div>
      ) : null}

      <PaneCloseButton title={title} isSplitCell={isSplitCell} effectiveClosePane={effectiveClosePane} />
    </div>
  );
}

/** Split-pane focus controls: "Exit focus" while maximised, plus the fullscreen/restore glyph. */
function PaneFocusControls({
  isSplitCell,
  compactSplitCell,
  isMaximizedPane,
  effectiveToggleMaximize,
}: {
  readonly isSplitCell: boolean;
  readonly compactSplitCell: boolean;
  readonly isMaximizedPane: boolean;
  readonly effectiveToggleMaximize: (() => void) | undefined;
}) {
  if (!isSplitCell || effectiveToggleMaximize === undefined) return null;
  return (
    <>
      {isMaximizedPane ? (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          shape="pill"
          data-ui="pane-exit-focus"
          onClick={effectiveToggleMaximize}
          className="h-6 shrink-0 px-2.5 text-ui-xs font-normal text-muted-foreground hover:text-foreground touch-or-compact:h-11"
        >
          Exit focus · Esc
        </Button>
      ) : null}
      {compactSplitCell ? null : (
        <IconButton
          label={isMaximizedPane ? 'Restore split layout (Esc)' : 'Fullscreen pane'}
          size="icon-sm"
          data-ui="pane-header-maximize"
          onClick={effectiveToggleMaximize}
          // Below 420px, fullscreen lives in the conversation menu.
          className="hidden size-6 rounded-lg text-muted-foreground hover:text-foreground @[420px]/thread:inline-flex touch-or-compact:size-11"
        >
          {isMaximizedPane ? (
            <ArrowsInSimple size={12} aria-hidden="true" />
          ) : (
            <ArrowsOutSimple size={12} aria-hidden="true" />
          )}
        </IconButton>
      )}
    </>
  );
}

function PaneCloseButton({
  title,
  isSplitCell,
  effectiveClosePane,
}: {
  readonly title: string;
  readonly isSplitCell: boolean;
  readonly effectiveClosePane: (() => void) | undefined;
}) {
  if (effectiveClosePane === undefined) return null;
  return (
    <IconButton
      label={`Close pane (${title})`}
      size="icon-sm"
      data-ui="close-pane"
      onClick={effectiveClosePane}
      className={cn(
        'rounded-lg text-muted-foreground hover:text-foreground touch-or-compact:size-11',
        isSplitCell ? 'size-6' : 'size-7',
      )}
    >
      <X size={12} aria-hidden="true" />
    </IconButton>
  );
}
