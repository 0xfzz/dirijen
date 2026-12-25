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
import { type ReactNode, useEffect, useState } from 'react';
import { ThreadHeaderCoordinationPill } from '../coordination/thread-header-pill.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { modKeyLabel } from '../lib/platform.ts';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { sessionStateLabel } from '../sidebar/session-title.ts';
import { type Refusal, RefusalNotice } from './controls/refusal.tsx';
import { ConversationActionsMenu } from './conversation-actions-menu.tsx';
import { SessionCwdContextBar, SessionCwdContextBarView } from './cwd-context-pill.tsx';
import { usePaneActions } from './pane-actions-context.tsx';
import type { SplitCandidate } from './split-candidates.ts';

export type { SplitCandidate } from './split-candidates.ts';

export interface ThreadHeaderProps {
  readonly session: Session | undefined;
  readonly title: string;
  readonly waitingCount?: number;
  /** False inside individual split-pane cells when workspace chrome owns top controls. */
  readonly showShellControls?: boolean;
  /** Compact split-pane cells use the shared workspace bar as their only top chrome. */
  readonly hidden?: boolean;
  /** Highlight when this pane is the active target for the single composer. */
  readonly isFocusedPane?: boolean;
  /** True when this pane is expanded fullscreen over sibling panes. */
  readonly isMaximizedPane?: boolean;
  /** 1-based slot number shown inside split pane headers to match the composer target strip. */
  readonly paneNumber?: number | undefined;
  readonly onClosePane?: (() => void) | undefined;
  readonly onToggleMaximizePane?: (() => void) | undefined;
  readonly splitCandidates?: readonly SplitCandidate[] | undefined;
}

/**
 * Explicit data/callbacks for the presentational thread header. Production's
 * `ThreadHeader` resolves these from ambient hooks; `/gallery`, plugins and
 * tests inject deterministic values instead.
 */
export interface ThreadHeaderViewProps extends ThreadHeaderProps {
  readonly status?: EventHubStatus | undefined;
  readonly compact?: boolean | undefined;
  readonly sessionsOpen?: boolean | undefined;
  readonly activePanel?: RightPanelId | null | undefined;
  readonly onToggleSessions?: (() => void) | undefined;
  readonly onTogglePanel?: ((panel: RightPanelId) => void) | undefined;
  readonly renameOpen?: boolean | undefined;
  readonly onRenameOpenChange?: ((open: boolean) => void) | undefined;
  readonly refusal?: Refusal | null | undefined;
  /** Lifts the conversation menu's refusal up to the header's notice bar. */
  readonly onConversationRefusal?: ((refusal: Refusal | null) => void) | undefined;
  readonly gitContext?: SessionGitContext | null | undefined;
  readonly onRefreshGit?: (() => void) | undefined;
  readonly coordinationPill?: ReactNode | undefined;
}

/** Connection state: silent when live, clear badge only when reconnecting. */
function ConnectionIndicator({ status }: { status: EventHubStatus }) {
  if (status.connected) return null;
  return (
    <StatusBadge tone="warning" pulse title={status.error ?? 'Reconnecting'}>
      Reconnecting
    </StatusBadge>
  );
}

/**
 * Presentational main column header: navigation toggle, conversation title +
 * harness context, quiet live/state indicators, conversation menu, and inspector toggle.
 */
export function ThreadHeaderView({
  session,
  title,
  waitingCount = 0,
  showShellControls = true,
  hidden = false,
  isFocusedPane = false,
  isMaximizedPane = false,
  paneNumber,
  onClosePane,
  onToggleMaximizePane,
  splitCandidates,
  status = { connected: true, error: null, lastSeq: 0 },
  compact = false,
  sessionsOpen = false,
  activePanel = null,
  onToggleSessions,
  onTogglePanel,
  renameOpen = false,
  onRenameOpenChange = () => {},
  refusal = null,
  onConversationRefusal,
  gitContext,
  onRefreshGit,
  coordinationPill,
}: ThreadHeaderViewProps) {
  const isCompact = compact;
  const activeTurn = session?.state === 'working' || session?.state === 'starting';
  const showStateBadge = session !== undefined && session.state !== 'idle';
  const isSplitCell = !showShellControls;
  const compactSplitCell = isCompact && isSplitCell && !isMaximizedPane;
  const effectiveToggleMaximize = showShellControls ? undefined : onToggleMaximizePane;
  const effectiveClosePane = showShellControls ? undefined : onClosePane;

  if (hidden) return null;

  return (
    <>
      <header
        data-ui="thread-header"
        data-pane-focused={isSplitCell ? (isFocusedPane ? 'true' : 'false') : undefined}
        className={cn(
          'flex shrink-0 items-center gap-1.5 overflow-hidden border-b bg-background px-2 select-none transition-colors duration-(--duration-fast) @[440px]/thread:px-3',
          isSplitCell
            ? cn('h-9 border-border', isFocusedPane ? 'bg-background' : 'bg-muted/20')
            : 'h-10 border-border touch-or-compact:h-11',
        )}
      >
        {showShellControls && onToggleSessions !== undefined ? (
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
              {sessionsOpen
                ? `Hide conversations (${modKeyLabel()}B)`
                : `Show conversations (${modKeyLabel()}B)`}
            </TooltipContent>
          </Tooltip>
        ) : null}

        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden pl-0.5">
          {session === undefined ? (
            <h1 className="m-0 min-w-0 flex-1 truncate text-foreground type-section-title-compact">
              {title}
            </h1>
          ) : (
            <>
              {paneNumber !== undefined && isSplitCell ? (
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
              ) : null}
              {isSplitCell ? (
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
              ) : (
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
              )}
              {compactSplitCell ? null : (
                <div
                  className={cn(
                    'hidden min-w-0 flex-1 overflow-hidden',
                    isSplitCell ? '@[460px]/thread:block' : '@[520px]/thread:block',
                  )}
                >
                  {gitContext === undefined ? (
                    <SessionCwdContextBar session={session} />
                  ) : (
                    <SessionCwdContextBarView
                      cwd={session.cwd}
                      gitContext={gitContext}
                      onRefresh={onRefreshGit}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {coordinationPill ?? null}
          <Slot
            id="thread.header.coordination"
            context={{ session, title, busy: activeTurn, waitingCount }}
            className="flex items-center gap-1"
          />
          <Slot
            id="thread.header.right"
            context={{ session, title, busy: activeTurn, waitingCount }}
            className="flex items-center gap-1"
          />
          {showStateBadge ? (
            <StatusBadge
              tone={sessionTone(session.state)}
              pulse={activeTurn}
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
              compact={isCompact}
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
      </header>

      {refusal === null ? null : (
        <div className="shrink-0 border-b border-border bg-background px-3 py-2">
          <RefusalNotice refusal={refusal} />
        </div>
      )}
    </>
  );
}

/** Hook-connected production adapter for `ThreadHeaderView`. */
export function ThreadHeader(props: ThreadHeaderProps) {
  const { status, compact, sessionsOpen, activePanel, onToggleSessions, onTogglePanel } = usePaneActions();
  const [renameOpen, setRenameOpen] = useState(false);
  // The menu owns its own action/export instances; the header only displays their
  // refusals. Creating duplicate hooks here is what made `refusal` permanently null.
  const [menuRefusal, setMenuRefusal] = useState<Refusal | null>(null);
  const sessionId = props.session?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: switching sessions must clear stale refusal banners
  useEffect(() => {
    setMenuRefusal(null);
  }, [sessionId]);

  return (
    <ThreadHeaderView
      {...props}
      status={status}
      compact={compact}
      sessionsOpen={sessionsOpen}
      activePanel={activePanel}
      onToggleSessions={onToggleSessions}
      onTogglePanel={onTogglePanel}
      renameOpen={renameOpen}
      onRenameOpenChange={setRenameOpen}
      onConversationRefusal={setMenuRefusal}
      refusal={menuRefusal}
      coordinationPill={<ThreadHeaderCoordinationPill session={props.session} />}
    />
  );
}
