import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type ReactNode, useEffect, useState } from 'react';
import { ThreadHeaderCoordinationPill } from '../coordination/thread-header-pill.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { type Refusal, RefusalNotice } from './controls/refusal.tsx';
import {
  ThreadHeaderActions,
  ThreadHeaderTitle,
  ThreadNavigationToggle,
} from './header/thread-header-parts.tsx';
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
  onRenameOpenChange = () => undefined,
  refusal = null,
  onConversationRefusal,
  gitContext,
  onRefreshGit,
  coordinationPill,
}: ThreadHeaderViewProps) {
  const isCompact = compact;
  const activeTurn = session?.state === 'working' || session?.state === 'starting';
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
        {showShellControls ? (
          <ThreadNavigationToggle sessionsOpen={sessionsOpen} onToggleSessions={onToggleSessions} />
        ) : null}

        <ThreadHeaderTitle
          session={session}
          title={title}
          paneNumber={paneNumber}
          isSplitCell={isSplitCell}
          isFocusedPane={isFocusedPane}
          compactSplitCell={compactSplitCell}
          onRenameOpenChange={onRenameOpenChange}
          gitContext={gitContext}
          onRefreshGit={onRefreshGit}
        />

        <ThreadHeaderActions
          session={session}
          title={title}
          busy={activeTurn}
          waitingCount={waitingCount}
          coordinationPill={coordinationPill}
          status={status}
          showShellControls={showShellControls}
          isSplitCell={isSplitCell}
          compactSplitCell={compactSplitCell}
          isMaximizedPane={isMaximizedPane}
          compact={isCompact}
          activePanel={activePanel}
          effectiveToggleMaximize={effectiveToggleMaximize}
          effectiveClosePane={effectiveClosePane}
          renameOpen={renameOpen}
          onRenameOpenChange={onRenameOpenChange}
          splitCandidates={splitCandidates}
          onConversationRefusal={onConversationRefusal}
          onTogglePanel={onTogglePanel}
        />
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
