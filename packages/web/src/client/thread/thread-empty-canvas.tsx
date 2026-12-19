import type { Session } from '@dirijen/web-sdk';
import { Button, Kbd, Slot } from '@dirijen/web-sdk/ui';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { ArrowRight, GitBranch } from '@phosphor-icons/react';
import { HarnessLabel } from '../lib/harness-meta.tsx';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { rankThreadStarters } from './thread-starters.ts';

interface ThreadEmptyCanvasProps {
  readonly session?: Session | undefined;
  readonly branchLabel?: string | null | undefined;
  readonly dirtyCount?: number | undefined;
  readonly busy?: boolean | undefined;
  /** Dispatches a starter prompt into the session composer; falls back to the shared prompt loader. */
  readonly onSelectStarter?: ((prompt: string) => void) | undefined;
}

/**
 * The blank-session canvas (Archetype A): session execution context plus
 * one-tap contextual starters, chromeless. Positioning is the caller's job —
 * `TranscriptView` centers this on desktop and anchors it in the thumb zone
 * on compact viewports.
 */
export function ThreadEmptyCanvas({
  session,
  branchLabel,
  dirtyCount = 0,
  busy = false,
  onSelectStarter,
}: ThreadEmptyCanvasProps) {
  const starters = rankThreadStarters({ dirtyCount });
  const selectStarter = (prompt: string): void => {
    if (onSelectStarter !== undefined) {
      onSelectStarter(prompt);
    } else {
      loadPromptInComposer(prompt);
    }
  };

  const cwdLabel = session !== undefined && session.cwd.trim() !== '' ? shortPath(session.cwd, 2) : null;

  return (
    <div
      data-ui="transcript-empty-canvas"
      className="mx-auto flex w-full max-w-xl flex-col items-center gap-4 px-1 py-2 select-none"
    >
      {session === undefined && branchLabel == null ? null : (
        <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
          {session === undefined ? null : <HarnessLabel adapterId={session.adapterId} size={13} />}
          {cwdLabel === null ? null : (
            <>
              {session === undefined ? null : <span aria-hidden="true">·</span>}
              <span className="max-w-56 truncate font-medium text-foreground/80" title={session?.cwd}>
                {cwdLabel}
              </span>
            </>
          )}
          {branchLabel == null ? null : (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <GitBranch size={12} aria-hidden="true" />
                <span>{branchLabel}</span>
                {dirtyCount > 0 ? <span className="text-warning">{`· ${dirtyCount} modified`}</span> : null}
              </span>
            </>
          )}
        </div>
      )}

      <div className="w-full overflow-hidden rounded-xl border border-border bg-muted/10">
        {starters.map((starter) => (
          <Button
            key={starter.id}
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            data-ui="transcript-starter"
            data-starter-id={starter.id}
            onClick={() => selectStarter(starter.prompt)}
            className="h-auto min-h-9 w-full justify-between gap-3 rounded-none border-b border-border-subtle px-3.5 py-2.5 text-left font-normal last:border-b-0 hover:bg-accent/50 touch-or-compact:min-h-11"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui-sm font-medium text-foreground">{starter.title}</span>
              <span className="block truncate text-ui-xs text-muted-foreground">{starter.hint}</span>
            </span>
            <ArrowRight size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </Button>
        ))}
        <Slot id="transcript.empty.starters" context={{ session, dirtyCount, busy }} />
      </div>

      <div className="flex items-center gap-2 text-ui-2xs text-muted-foreground/80 max-compact:hidden">
        <span className="inline-flex items-center gap-1">
          <Kbd>@</Kbd>
          <span>mention file</span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          <Kbd>/</Kbd>
          <span>command</span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          <Kbd>⇧Tab</Kbd>
          <span>cycle mode</span>
        </span>
      </div>
    </div>
  );
}
