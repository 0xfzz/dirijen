import type { Session } from '@dirijen/web-sdk';
import {
  defineSurface,
  Slot,
  Tabs,
  TabsList,
  TabsTrigger,
  useInspectorPresentation,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ReactNode } from 'react';
import { isInternalStateKey } from '../coordination/selectors.ts';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';

export type AgentsTab = 'run' | 'inbox' | 'state' | 'activity';

export interface AgentsPanelHeaderProps {
  readonly session: Session;
  readonly run: CoordinationRunHook;
  readonly tab: AgentsTab;
  readonly onTabChange: (tab: AgentsTab) => void;
  readonly needsYouCount: number;
  readonly rosterCount: number;
  /** Run-level actions menu, shown beside the tabs while the Run view is active. */
  readonly menu?: ReactNode;
}

/** "Run 3" style label: the count follows the name, and is dropped when there is nothing to count. */
function tabLabel(name: string, count: number | null): string {
  if (count === null) return `${name} –`;
  return count > 0 ? `${name} ${count}` : name;
}

export const AgentsPanelHeader = defineSurface('inspector.agents.header', AgentsPanelHeaderView);

function AgentsPanelHeaderView({
  session,
  run,
  tab,
  onTabChange,
  needsYouCount,
  rosterCount,
  menu,
}: AgentsPanelHeaderProps) {
  const loaded = run.hasLoaded;
  const { overlay } = useInspectorPresentation();
  const triggerClass = 'min-w-0 flex-auto px-1 text-center @[320px]/inspector:px-2.5';
  return (
    <header
      className={cn(
        'sticky top-0 z-20 shrink-0 border-b border-sidebar-border',
        overlay ? 'bg-card' : 'bg-sidebar',
      )}
    >
      <div className="flex items-center gap-1 px-2.5 py-2 @[320px]/inspector:px-3">
        <Tabs
          value={tab}
          onValueChange={(value) => onTabChange(value as AgentsTab)}
          className="flex h-full min-w-0 flex-1 gap-0"
        >
          <TabsList
            variant="solid"
            size="sm"
            aria-label="Agents views"
            data-ui="agents-view-tabs"
            className="flex w-full min-w-0 flex-1 flex-nowrap items-center"
          >
            <TabsTrigger value="run" className={triggerClass}>
              <span className="truncate">{tabLabel('Run', loaded ? rosterCount : null)}</span>
            </TabsTrigger>
            <TabsTrigger value="inbox" className={triggerClass}>
              <span className="truncate">{tabLabel('Inbox', loaded ? needsYouCount : null)}</span>
            </TabsTrigger>
            <TabsTrigger value="state" className={triggerClass}>
              <span className="truncate">
                {tabLabel(
                  'State',
                  loaded ? run.stateEntries.filter((entry) => !isInternalStateKey(entry.key)).length : null,
                )}
              </span>
            </TabsTrigger>
            <TabsTrigger value="activity" className={triggerClass}>
              <span className="truncate">Activity</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex shrink-0 items-center gap-1">
          <Slot id="agents.run.header.actions" context={{ session, run }} />
          {menu}
        </div>
      </div>
    </header>
  );
}
