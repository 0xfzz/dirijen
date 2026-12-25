import type { Session } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Slot,
  StatusBadge,
  StatusDot,
  Tabs,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, DotsThree, Plus, Robot, UserSwitch, WarningCircle } from '@phosphor-icons/react';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';

export type AgentsTab = 'run' | 'inbox' | 'state' | 'activity';

export interface AgentsPanelHeaderProps {
  readonly session: Session;
  readonly run: CoordinationRunHook;
  readonly connected: boolean;
  readonly tab: AgentsTab;
  readonly onTabChange: (tab: AgentsTab) => void;
  readonly needsYouCount: number;
  readonly childSessionIds: readonly string[];
  readonly canOpenAllPanes: boolean;
  readonly onOpenAllPanes: () => void;
  readonly onOpenSettings: () => void;
  readonly onSpawnAgent: () => void;
  readonly onDelegateSession: () => void;
  readonly activeDescendantCount: number;
  readonly onRequestCancelAll: () => void;
  readonly onRequestCloseRun: () => void;
  readonly showRefreshBanner: boolean;
}

export function AgentsPanelHeader({
  session,
  run,
  connected,
  tab,
  onTabChange,
  needsYouCount,
  childSessionIds,
  canOpenAllPanes,
  onOpenAllPanes,
  onOpenSettings,
  onSpawnAgent,
  onDelegateSession,
  activeDescendantCount,
  onRequestCancelAll,
  onRequestCloseRun,
  showRefreshBanner,
}: AgentsPanelHeaderProps) {
  return (
    <header className="sticky top-0 z-20 shrink-0 border-b border-sidebar-border bg-sidebar">
      <div className="flex h-9 items-center gap-1.5 px-2.5 touch-or-compact:h-11">
        <Tabs
          value={tab}
          onValueChange={(value) => onTabChange(value as AgentsTab)}
          className="flex h-full min-w-0 flex-1 gap-0"
        >
          <TabsList
            variant="line"
            size="sm"
            aria-label="Agents views"
            data-ui="agents-view-tabs"
            className="h-full w-full min-w-0 flex-1 flex-nowrap justify-start gap-0 overflow-x-auto border-b-0"
          >
            <TabsTrigger
              value="run"
              aria-label={run.participants.length > 0 ? `Run (${run.participants.length})` : 'Run'}
              count={run.participants.length > 0 ? run.participants.length : undefined}
            >
              <span>Run</span>
            </TabsTrigger>
            <TabsTrigger
              value="inbox"
              aria-label={needsYouCount > 0 ? `Inbox (${needsYouCount})` : 'Inbox'}
              badge={
                needsYouCount > 0 ? (
                  <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
                    {needsYouCount}
                  </Badge>
                ) : undefined
              }
            >
              <span>Inbox</span>
            </TabsTrigger>
            <TabsTrigger
              value="state"
              aria-label={run.stateEntries.length > 0 ? `State (${run.stateEntries.length})` : 'State'}
              count={run.stateEntries.length > 0 ? run.stateEntries.length : undefined}
            >
              <span>State</span>
            </TabsTrigger>
            <TabsTrigger value="activity">
              <span>Activity</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex shrink-0 items-center gap-0.5">
          {!connected ? (
            <StatusBadge
              tone="warning"
              size="sm"
              data-ui="coordination-connection-state"
              title="Reconnecting live stream"
              icon={<StatusDot tone="warning" pulse />}
              className="h-7 border-warning-border px-1.5 text-ui-xs text-warning"
            >
              <span className="hidden @[24rem]/inspector:inline">Reconnecting</span>
            </StatusBadge>
          ) : null}
          {run.refreshing ? (
            <span
              data-ui="coordination-refresh-indicator"
              title="Refreshing coordination run"
              className="inline-flex size-7 items-center justify-center text-muted-foreground"
            >
              <ArrowsClockwise size={13} className="animate-spin" aria-hidden="true" />
              <span className="sr-only">Refreshing coordination run</span>
            </span>
          ) : null}
          <Slot id="agents.run.header.actions" context={{ session, run }} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                data-ui="agents-add-menu"
                aria-label="Mention agent or session"
                title="Mention agent or session"
                className="size-7 text-muted-foreground hover:text-foreground"
              >
                <Plus size={14} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem data-ui="agents-mention-profile" onSelect={onSpawnAgent}>
                <Robot size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Spawn agent…</span>
              </DropdownMenuItem>
              <DropdownMenuItem data-ui="agents-mention-session" onSelect={onDelegateSession}>
                <UserSwitch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>Delegate to session…</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton type="button" size="icon-sm" variant="ghost" label="Agents panel actions">
                <DotsThree size={15} aria-hidden="true" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem
                disabled={childSessionIds.length === 0 || !canOpenAllPanes}
                onSelect={onOpenAllPanes}
              >
                <span>Open all panes</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onOpenSettings}>
                <span>Open Agent Catalog settings</span>
              </DropdownMenuItem>
              {run.rootId !== null ? (
                <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(run.rootId ?? '')}>
                  <span>Copy run id</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={run.refreshing} onSelect={() => void run.refresh()}>
                <ArrowsClockwise
                  size={13}
                  className={
                    run.refreshing
                      ? 'shrink-0 animate-spin text-muted-foreground'
                      : 'shrink-0 text-muted-foreground'
                  }
                  aria-hidden="true"
                />
                <span>{run.refreshing ? 'Refreshing…' : 'Refresh'}</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={activeDescendantCount === 0} onSelect={onRequestCancelAll}>
                <span>Cancel all…</span>
              </DropdownMenuItem>
              {run.rootId !== null && (run.run === null || run.run.state === 'active') ? (
                <DropdownMenuItem onSelect={onRequestCloseRun}>
                  <span>Close run…</span>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {showRefreshBanner ? (
        <Alert
          data-ui="coordination-refresh-error"
          variant="destructive"
          className="mx-2.5 mb-1.5 px-2.5 py-1.5 text-ui-xs"
        >
          <WarningCircle size={13} aria-hidden="true" />
          <AlertDescription className="flex items-center gap-2 text-ui-xs">
            <span className="min-w-0 flex-1 break-words">{run.error}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={run.refreshing}
              onClick={() => void run.refresh()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </header>
  );
}
