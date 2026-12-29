/**
 * Detached runs: a coordinator's chat was deleted but its run is still active.
 * Only a person can bind such a run to a new chat, so the notice offers an
 * explicit "Adopt here" action for the current session.
 */

import { Alert, AlertDescription, Button, Overridable } from '@dirijen/web-sdk/ui';
import { LinkBreak } from '@phosphor-icons/react';

export interface DetachedRun {
  readonly rootId: string;
  readonly title: string;
  readonly runningChildren: number;
}

export interface DetachedRunsNoticeProps {
  readonly runs: readonly DetachedRun[];
  /** Run currently being adopted, if any. */
  readonly busyRootId?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly onAdopt: (rootId: string) => void;
}

function DetachedRunsList({ runs, busyRootId = null, error = null, onAdopt }: DetachedRunsNoticeProps) {
  return (
    <div data-ui="coordination-detached-runs" className="mx-2 mb-2 flex flex-col gap-1.5">
      {runs.map((run) => (
        <Alert key={run.rootId} variant="warning" size="compact">
          <LinkBreak size={13} aria-hidden="true" />
          <AlertDescription className="flex min-w-0 flex-col gap-1.5 text-ui-xs">
            <span className="min-w-0 break-words">
              {`${run.title} lost its chat. ${run.runningChildren} agent${run.runningChildren === 1 ? '' : 's'} still working; reports wait for a new coordinator.`}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busyRootId !== null}
              onClick={() => onAdopt(run.rootId)}
              className="w-full justify-center whitespace-nowrap"
            >
              {busyRootId === run.rootId ? 'Adopting…' : 'Adopt here'}
            </Button>
          </AlertDescription>
        </Alert>
      ))}
      {error !== null ? (
        <Alert variant="destructive" size="compact">
          <AlertDescription className="text-ui-xs">{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

export function DetachedRunsNotice(props: DetachedRunsNoticeProps) {
  if (props.runs.length === 0) return null;
  return (
    <Overridable
      id="inspector.agents.detached-runs"
      props={{ runs: props.runs }}
      fallback={() => <DetachedRunsList {...props} />}
    />
  );
}
