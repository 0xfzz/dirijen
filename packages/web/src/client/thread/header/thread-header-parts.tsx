import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import {
  Button,
  IconButton,
  Slot,
  StatusBadge,
  sessionTone,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsInSimple, ArrowsOutSimple, SidebarSimple, X } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import type { EventHubStatus } from '../../hooks/event-hub.ts';
import { modKeyLabel } from '../../lib/platform.ts';
import { PanelLauncher } from '../../panels/panel-launcher.tsx';
import type { RightPanelId } from '../../panels/panel-pins.ts';
import { sessionStateLabel } from '../../sidebar/session-title.ts';
import type { Refusal } from '../controls/refusal.tsx';
import { ConversationActionsMenu } from '../conversation-actions-menu.tsx';
import { SessionCwdContextBar, SessionCwdContextBarView } from '../cwd-context-pill.tsx';
import type { SplitCandidate } from '../split-candidates.ts';

/** Connection state: silent when live, clear badge only when reconnecting. */
function ConnectionIndicator({ status }: { status: EventHubStatus }) {
  if (status.connected) return null;
  return (
    <StatusBadge tone="warning" pulse title={status.error ?? 'Reconnecting'}>
      Reconnecting
    </StatusBadge>
  );
}

/** Presentational main column header: navigation toggle, conversation title +
 * harness context, quiet live/state indicators, conversation menu, and inspector toggle.
 */
export function ThreadNavigationToggle({
  sessionsOpen,
  onToggleSessions,
}: {
  readonly sessionsOpen: boolean;
  readonly onToggleSessions: (() => void) | undefined;
}) {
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
            'size-7 shrink-0 rounded-md touch-or-compact:size-9',
            sessionsOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <SidebarSimple size={15} aria-hidden="true" />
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
        'inline-flex shrink-0 items-center justify-center tabular-nums',
        'type-identifier',
        isFocusedPane ? 'text-brand' : 'text-muted-foreground',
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
            'h-6 touch-or-compact:h-8 min-h-0 min-w-0 max-w-full shrink overflow-hidden justify-start rounded-md px-1.5 py-0 text-left hover:bg-muted/60 text-ui-xs',
            isFocusedPane ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground',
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
        'type-control touch-or-compact:text-ui-md',
      )}
    >
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => onRenameOpenChange(true)}
        title="Rename conversation"
        className="h-6 touch-or-compact:h-8 min-h-0 min-w-0 max-w-full shrink overflow-hidden justify-start rounded-md px-1.5 py-0 text-left hover:bg-muted/60 text-ui-sm touch-or-compact:text-ui-md font-semibold text-foreground"
      >
        <span className="truncate">{title}</span>
      </Button>
    </h1>
  );
}

function ThreadCwdContext({
  session,
  gitContext,
  onRefreshGit,
  className,
}: {
  readonly session: Session;
  readonly gitContext: SessionGitContext | null | undefined;
  readonly onRefreshGit: (() => void) | undefined;
  readonly className: string;
}) {
  return (
    <div className={className}>
      {gitContext === undefined ? (
        <SessionCwdContextBar session={session} />
      ) : (
        <SessionCwdContextBarView cwd={session.cwd} gitContext={gitContext} onRefresh={onRefreshGit} />
      )}
    </div>
  );
}

export function ThreadHeaderTitle({
  session,
  title,
  paneNumber,
  isSplitCell,
  isFocusedPane,
  compactSplitCell,
  onRenameOpenChange,
  gitContext,
  onRefreshGit,
}: {
  readonly session: Session | undefined;
  readonly title: string;
  readonly paneNumber: number | undefined;
  readonly isSplitCell: boolean;
  readonly isFocusedPane: boolean;
  readonly compactSplitCell: boolean;
  readonly onRenameOpenChange: (open: boolean) => void;
  readonly gitContext: SessionGitContext | null | undefined;
  readonly onRefreshGit: (() => void) | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden pl-0.5">
      {session === undefined ? (
        <h1 className="m-0 min-w-0 flex-1 truncate text-foreground type-section-title-compact">{title}</h1>
      ) : (
        <>
          {paneNumber !== undefined && isSplitCell ? (
            <ThreadPaneNumberBadge paneNumber={paneNumber} isFocusedPane={isFocusedPane} />
          ) : null}
          <ThreadTitleHeading
            title={title}
            isSplitCell={isSplitCell}
            isFocusedPane={isFocusedPane}
            onRenameOpenChange={onRenameOpenChange}
          />
          {compactSplitCell ? null : (
            <ThreadCwdContext
              session={session}
              gitContext={gitContext}
              onRefreshGit={onRefreshGit}
              className={cn(
                'hidden min-w-0 flex-1 overflow-hidden',
                isSplitCell ? '@[460px]/thread:block' : '@[520px]/thread:block',
              )}
            />
          )}
        </>
      )}
    </div>
  );
}

export function ThreadHeaderActions({
  session,
  title,
  busy,
  waitingCount,
  coordinationPill,
  status,
  showShellControls,
  isSplitCell,
  compactSplitCell,
  isMaximizedPane,
  compact,
  activePanel,
  effectiveToggleMaximize,
  effectiveClosePane,
  renameOpen,
  onRenameOpenChange,
  splitCandidates,
  onConversationRefusal,
  onTogglePanel,
}: {
  readonly session: Session | undefined;
  readonly title: string;
  readonly busy: boolean;
  readonly waitingCount: number;
  readonly coordinationPill: ReactNode;
  readonly status: EventHubStatus;
  readonly showShellControls: boolean;
  readonly isSplitCell: boolean;
  readonly compactSplitCell: boolean;
  readonly isMaximizedPane: boolean;
  readonly compact: boolean;
  readonly activePanel: RightPanelId | null;
  readonly effectiveToggleMaximize: (() => void) | undefined;
  readonly effectiveClosePane: (() => void) | undefined;
  readonly renameOpen: boolean;
  readonly onRenameOpenChange: (open: boolean) => void;
  readonly splitCandidates: readonly SplitCandidate[] | undefined;
  readonly onConversationRefusal: ((refusal: Refusal | null) => void) | undefined;
  readonly onTogglePanel: ((panel: RightPanelId) => void) | undefined;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {coordinationPill ?? null}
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
      {session !== undefined && session.state !== 'idle' ? (
        <StatusBadge
          tone={sessionTone(session.state)}
          pulse={busy}
          className="hidden @[420px]/thread:inline-flex"
        >
          {sessionStateLabel(session.state)}
        </StatusBadge>
      ) : null}

      <span className={status.connected ? 'hidden @[560px]/thread:inline-flex' : 'inline-flex'}>
        {showShellControls ? <ConnectionIndicator status={status} /> : null}
      </span>

      {isSplitCell && !compactSplitCell && effectiveToggleMaximize !== undefined ? (
        <IconButton
          label={isMaximizedPane ? 'Restore split layout' : 'Fullscreen pane'}
          size="icon-sm"
          data-ui="pane-header-maximize"
          onClick={effectiveToggleMaximize}
          className="hidden size-7 rounded-md text-muted-foreground/75 hover:text-foreground @[320px]/thread:inline-flex touch-or-compact:size-9"
        >
          {isMaximizedPane ? (
            <ArrowsInSimple size={12} aria-hidden="true" />
          ) : (
            <ArrowsOutSimple size={12} aria-hidden="true" />
          )}
        </IconButton>
      ) : null}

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
          className={isSplitCell ? 'size-7 touch-or-compact:size-9' : 'size-7 touch-or-compact:size-9'}
        />
      )}

      {showShellControls && onTogglePanel !== undefined ? (
        <PanelLauncher
          hasSession={session !== undefined}
          activePanel={activePanel}
          waitingCount={waitingCount}
          compact={compact}
          onToggle={onTogglePanel}
        />
      ) : null}

      {effectiveClosePane === undefined ? null : (
        <IconButton
          label={`Close pane (${title})`}
          size="icon-sm"
          data-ui="close-pane"
          onClick={effectiveClosePane}
          className="size-7 rounded-md text-muted-foreground/75 hover:text-foreground touch-or-compact:size-9"
        >
          <X size={12} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}
