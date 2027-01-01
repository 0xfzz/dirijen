/** Detached-run recovery with enough identity to make adoption or cleanup safe. */

import {
  Alert,
  AlertDescription,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { folderName, formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { CaretRight, LinkBreak } from '@phosphor-icons/react';

export interface DetachedRun {
  readonly rootId: string;
  readonly title: string;
  readonly runningChildren: number;
  readonly cwd: string;
  readonly participants: readonly string[];
  readonly updatedAt: number;
}

export interface DetachedRunsNoticeProps {
  readonly runs: readonly DetachedRun[];
  readonly busyRootId?: string | null | undefined;
  readonly busyAction?: 'adopt' | 'close' | null | undefined;
  readonly error?: string | null | undefined;
  readonly onAdopt: (rootId: string) => void;
  readonly onClose: (rootId: string) => void;
}

function relativeAge(timestamp: number): string {
  const value = formatRelativeTime(timestamp);
  return value === 'now' || value === '' ? 'just now' : `${value} ago`;
}

function DetachedRunsList({
  runs,
  busyRootId = null,
  busyAction = null,
  error = null,
  onAdopt,
  onClose,
}: DetachedRunsNoticeProps) {
  return (
    // Folded by default: an old stray run must not push this chat's own agents off the screen.
    <Collapsible data-ui="coordination-detached-runs" className="mx-2 my-2 flex flex-col gap-1.5">
      <CollapsibleTrigger
        data-ui="coordination-detached-toggle"
        className="group/detached flex min-h-8 items-center gap-1.5 rounded-md px-1 text-left text-ui-xs font-medium text-warning touch-or-compact:min-h-11"
      >
        <LinkBreak size={13} aria-hidden="true" />
        <span>{`${runs.length} detached run${runs.length === 1 ? '' : 's'}`}</span>
        <CaretRight
          size={12}
          className="transition-transform duration-(--duration-fast) group-data-[state=open]/detached:rotate-90"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1.5">
        {runs.map((run) => (
          <Alert key={run.rootId} variant="warning" size="compact" data-run-id={run.rootId}>
            <LinkBreak size={13} aria-hidden="true" />
            <AlertDescription className="flex min-w-0 flex-col gap-1.5 text-ui-xs">
              <span className="min-w-0 break-words font-medium text-foreground">{run.title}</span>
              <span className="min-w-0 truncate type-identifier text-muted-foreground" title={run.rootId}>
                {`Run ${run.rootId}`}
              </span>
              <span className="min-w-0 break-words">
                {`${folderName(run.cwd)} · ${relativeAge(run.updatedAt)} · ${run.runningChildren} agent${run.runningChildren === 1 ? '' : 's'} still working`}
              </span>
              {run.participants.length === 0 ? null : (
                <span className="min-w-0 break-words text-muted-foreground">
                  {`Participants: ${run.participants.join(', ')}`}
                </span>
              )}
              <span className="min-w-0 break-words text-muted-foreground">
                This run lost its chat. Adopt it here to resume coordination, or end it to dismiss stale
                reports.
              </span>
              <span className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyRootId !== null}
                  onClick={() => onAdopt(run.rootId)}
                  className="min-w-24 flex-1 justify-center whitespace-nowrap coarse:h-11"
                >
                  {busyRootId === run.rootId && busyAction === 'adopt' ? 'Adopting…' : 'Adopt here'}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busyRootId !== null}
                  onClick={() => onClose(run.rootId)}
                  className="min-w-20 flex-1 justify-center whitespace-nowrap text-destructive coarse:h-11 hover:text-destructive"
                >
                  {busyRootId === run.rootId && busyAction === 'close' ? 'Ending…' : 'End run'}
                </Button>
              </span>
            </AlertDescription>
          </Alert>
        ))}
      </CollapsibleContent>
      {error !== null ? (
        <Alert variant="destructive" size="compact">
          <AlertDescription className="text-ui-xs">{error}</AlertDescription>
        </Alert>
      ) : null}
    </Collapsible>
  );
}

const DetachedRunsSurface = defineSurface('inspector.agents.detached-runs', DetachedRunsList);

export function DetachedRunsNotice(props: DetachedRunsNoticeProps) {
  if (props.runs.length === 0) return null;
  return <DetachedRunsSurface {...props} />;
}
