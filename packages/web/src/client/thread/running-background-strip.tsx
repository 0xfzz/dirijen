import { Alert, AlertDescription, Button, defineSurface } from '@dirijen/web-sdk/ui';
import { Terminal, WarningCircle } from '@phosphor-icons/react';
import { useState } from 'react';
import { formatElapsed, type RunningBackgroundTask } from './running-tasks.ts';
import { type NowScheduler, useNow } from './use-now.ts';

export const RunningBackgroundStrip = defineSurface('thread.backgroundTasks', RunningBackgroundStripView);

/**
 * The running-background strip: one in-flow `Alert` line between the transcript
 * and the composer, the same slot (and shape) as the "Action needed" strip in
 * `SessionPane`. It is deliberately NOT a floating card over the transcript —
 * an overlay pinned to the viewport bottom overlapped the last lines (and the
 * composer's suggestion row) and grew a second row for every error. In flow,
 * it takes its own line, the transcript scrolls above it, and the composer
 * stays clear.
 *
 * One line, count + oldest age + actions: which command it is, its full
 * output and ages live in the task block itself (`View` jumps to the oldest).
 * The diagnosis rides along in the same line: busy means the turn is held
 * open for the shell (genuinely live); idle means no turn is running, so the
 * finish was probably lost (stale) — and stale strips offer the treatment,
 * marking the tasks cancelled, in the same place.
 */
function RunningBackgroundStripView({
  tasks,
  busy,
  onView,
  onMarkCancelled,
  now: fixedNow,
  clock,
  scheduler,
}: {
  tasks: readonly RunningBackgroundTask[];
  busy: boolean;
  /** Jump to a task block (the oldest, from the strip's View button). */
  onView: (task: RunningBackgroundTask) => void;
  /** Reconcile stale tasks as cancelled. Offered only when no turn is running. */
  onMarkCancelled?: ((tasks: readonly RunningBackgroundTask[]) => Promise<void> | void) | undefined;
  /** Host-supplied fixed clock value; renders elapsed time without ticking. */
  now?: number | undefined;
  /** Injected clock for the live elapsed time. */
  clock?: (() => number) | undefined;
  /** Injected timer scheduler for tests/embedding. */
  scheduler?: NowScheduler | undefined;
}) {
  const hasTasks = tasks.length > 0;
  const now = useNow(hasTasks, {
    ...(fixedNow !== undefined ? { now: fixedNow } : {}),
    ...(clock !== undefined ? { clock } : {}),
    ...(scheduler !== undefined ? { scheduler } : {}),
  });
  const [marking, setMarking] = useState(false);
  if (!hasTasks) return null;

  const stale = !busy;
  const oldest = tasks[0] as RunningBackgroundTask;
  const mark = (): void => {
    if (onMarkCancelled === undefined || marking) return;
    setMarking(true);
    void (async () => {
      try {
        await onMarkCancelled(tasks);
      } finally {
        setMarking(false);
      }
    })();
  };

  return (
    <div
      data-ui="running-background-strip"
      data-stale={stale ? 'true' : 'false'}
      className="shrink-0 bg-background px-4 pb-1 max-compact:px-3"
    >
      <Alert
        variant={stale ? 'warning' : 'info'}
        size="strip"
        className="mx-auto max-w-(--chat-content-max-width) flex-wrap items-center gap-2"
      >
        {stale ? (
          <WarningCircle size={15} className="shrink-0" aria-hidden="true" />
        ) : (
          <Terminal size={15} className="shrink-0 text-info" aria-hidden="true" />
        )}
        <AlertDescription className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-ui-xs">
          <span className="font-medium text-foreground">
            {stale ? `Background tasks look stale (${tasks.length})` : `Background running (${tasks.length})`}
          </span>
          <span className="text-muted-foreground">
            {stale
              ? 'no turn is running — a finish may have been lost'
              : `oldest running ${oldest.startedAt > 0 ? formatElapsed(now - oldest.startedAt) : '…'} · turn held open for it`}
          </span>
        </AlertDescription>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-ui="view-background-task"
          aria-label="View background task"
          onClick={() => onView(oldest)}
          className="shrink-0"
        >
          View
        </Button>
        {stale && onMarkCancelled !== undefined ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={marking}
            onClick={mark}
            className="shrink-0"
          >
            {marking ? 'Marking…' : 'Mark cancelled'}
          </Button>
        ) : null}
      </Alert>
    </div>
  );
}
