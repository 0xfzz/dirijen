/** The four Agents-panel tabs, as plugin surfaces. */

import type { Session } from '@dirijen/web-sdk';
import { Collapsible, CollapsibleContent, CollapsibleTrigger, defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight } from '@phosphor-icons/react';
import type { ComponentProps } from 'react';
import { ActivityView } from '../coordination/activity-view.tsx';
import { InboxView } from '../coordination/inbox-view.tsx';
import { ActivityFacts } from '../coordination/roster/activity-facts.tsx';
import { RunView } from '../coordination/run-view.tsx';
import { StateView } from '../coordination/state-view.tsx';
import type { CoordinationRunHook } from '../coordination/use-coordination-run.ts';
import { RecipeRunViewHost } from './agents-recipe-run-view.tsx';

type RunTabProps = Omit<ComponentProps<typeof RunView>, 'sessionId'> & {
  readonly session: Session;
};

function RunTab({ session, run, ...view }: RunTabProps) {
  return (
    <>
      <RecipeRunViewHost session={session} run={run} />
      <RunView run={run} sessionId={session.id} {...view} />
    </>
  );
}

type ActivityTabProps = Omit<
  ComponentProps<typeof ActivityView>,
  'onOpenWorkspace' | 'onSelectParticipant'
> & {
  readonly session: Session;
  readonly truncated: CoordinationRunHook['truncated'];
  readonly timelineOpen: boolean;
  readonly onTimelineOpenChange: (open: boolean) => void;
  readonly onSelectParticipant: (participantId: string) => void;
  readonly onOpenWorkspace: () => void;
};

function ActivityTab({ session, timelineOpen, onTimelineOpenChange, ...timeline }: ActivityTabProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <ActivityFacts session={session} />
      <Collapsible
        open={timelineOpen}
        onOpenChange={onTimelineOpenChange}
        className="mt-2 border-t border-border"
      >
        <CollapsibleTrigger
          variant="subtle"
          className="flex min-h-9 w-full items-center justify-between gap-2 px-3 py-2 text-ui-xs touch-or-compact:min-h-11"
        >
          <span>{`Timeline (${timeline.events.length})`}</span>
          <CaretRight
            size={12}
            aria-hidden="true"
            className={cn('shrink-0 text-muted-foreground transition-transform', timelineOpen && 'rotate-90')}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="flex max-h-112 flex-col overflow-hidden">
          <ActivityView {...timeline} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

export const AgentsRunSurface = defineSurface('inspector.agents.run', RunTab);
export const AgentsInboxSurface = defineSurface('inspector.agents.inbox', InboxView);
export const AgentsStateSurface = defineSurface('inspector.agents.state', StateView);
export const AgentsActivitySurface = defineSurface('inspector.agents.activity', ActivityTab);
