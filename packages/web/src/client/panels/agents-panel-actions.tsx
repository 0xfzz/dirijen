import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, DotsThree, FunnelSimple, UserPlus, UserSwitch, X } from '@phosphor-icons/react';
import { useRef } from 'react';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';

export interface AgentsPanelMenuProps {
  readonly run: CoordinationRunHook;
  readonly childSessionIds: readonly string[];
  readonly canOpenAllPanes: boolean;
  readonly onOpenAllPanes: () => void;
  readonly onOpenSettings: () => void;
  readonly onSpawnAgent: () => void;
  readonly onDelegateSession: () => void;
  readonly activeDescendantCount: number;
  readonly onRequestCancelAll: () => void;
  readonly onRequestCloseRun: () => void;
  readonly onOpenFilter: () => void;
}

export const AgentsPanelMenu = defineSurface('inspector.agents.menu', AgentsPanelMenuView);

/**
 * Run-level actions menu. Lives in the Agents tab row (Run tab only) so it sits
 * beside the view tabs instead of floating in the panel body.
 */
function AgentsPanelMenuView({
  run,
  childSessionIds,
  canOpenAllPanes,
  onOpenAllPanes,
  onOpenSettings,
  onSpawnAgent,
  onDelegateSession,
  activeDescendantCount,
  onRequestCancelAll,
  onRequestCloseRun,
  onOpenFilter,
}: AgentsPanelMenuProps) {
  // Picking Filter opens a field that must take focus; the menu would otherwise hand focus back to its trigger.
  const focusFilterOnClose = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-ui="agents-add-menu"
          aria-label="Agents panel actions"
          title="Agents panel actions"
          className="size-6.5 text-muted-foreground hover:text-foreground touch-or-compact:size-11"
        >
          <DotsThree size={14} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56"
        onCloseAutoFocus={(event) => {
          if (!focusFilterOnClose.current) return;
          focusFilterOnClose.current = false;
          event.preventDefault();
        }}
      >
        <DropdownMenuItem
          data-ui="agents-filter-open"
          onSelect={() => {
            focusFilterOnClose.current = true;
            onOpenFilter();
          }}
        >
          <FunnelSimple size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Filter agents…</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-ui="agents-mention-profile" onSelect={onSpawnAgent}>
          <UserPlus size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Spawn agent…</span>
        </DropdownMenuItem>
        <DropdownMenuItem data-ui="agents-mention-session" onSelect={onDelegateSession}>
          <UserSwitch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Delegate to session…</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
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
  );
}

export interface AgentsPanelFooterProps {
  readonly run: CoordinationRunHook;
  /** Roster filter is narrowing the list; the chip names it and clears it. */
  readonly rosterFilterActive: boolean;
  readonly onClearRosterFilter: () => void;
}

export const AgentsPanelFooter = defineSurface('inspector.agents.footer', AgentsPanelFooterView);

/** Run-tab footer: the active filter chip or refresh status. Renders nothing when neither applies. */
function AgentsPanelFooterView({ run, rosterFilterActive, onClearRosterFilter }: AgentsPanelFooterProps) {
  if (!rosterFilterActive && !run.refreshing) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 px-3 pb-3">
      {rosterFilterActive ? (
        <Button
          type="button"
          variant="chip"
          size="chip"
          data-ui="agents-filter-chip"
          title="Clear agent filter"
          onClick={onClearRosterFilter}
          className="gap-1.5 bg-muted font-medium hover:bg-muted/70"
        >
          <span>Filter active</span>
          <X size={11} aria-hidden="true" />
        </Button>
      ) : (
        <span
          data-ui="coordination-refresh-indicator"
          className="inline-flex items-center gap-1 type-dense-table text-muted-foreground"
        >
          <ArrowsClockwise size={11} className="animate-spin" aria-hidden="true" />
          <span>Refreshing</span>
        </span>
      )}
    </div>
  );
}
