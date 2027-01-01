import type { Session } from '@dirijen/web-sdk';
import { DirijenMark, defineSurface, Kbd, Slot } from '@dirijen/web-sdk/ui';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { GitBranch } from '@phosphor-icons/react';
import { HarnessLabel } from '../lib/harness-meta.tsx';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { StarterPromptStrip } from './new-session/starter-prompt-strip.tsx';
import { STARTER_PROMPTS } from './thread-starters.ts';

interface ThreadEmptyCanvasProps {
  readonly session?: Session | undefined;
  readonly branchLabel?: string | null | undefined;
  readonly dirtyCount?: number | undefined;
  readonly busy?: boolean | undefined;
  /** Dispatches a starter prompt into the session composer; falls back to the shared prompt loader. */
  readonly onSelectStarter?: ((prompt: string) => void) | undefined;
}

export type { StarterItem } from './new-session/starter-prompt-strip.tsx';
export { StarterPromptStrip } from './new-session/starter-prompt-strip.tsx';

export const ThreadEmptyCanvas = defineSurface('thread.emptyCanvas', ThreadEmptyCanvasView);

/**
 * The blank-session canvas (Archetype A): centered DirijenMark with horizontal
 * starter pills on desktop and a grouped Suggestions card list on compact/mobile.
 */
function ThreadEmptyCanvasView({
  session,
  branchLabel,
  dirtyCount = 0,
  busy = false,
  onSelectStarter,
}: ThreadEmptyCanvasProps) {
  const starters = STARTER_PROMPTS;
  const selectStarter = onSelectStarter ?? loadPromptInComposer;

  const cwdLabel = session !== undefined && session.cwd.trim() !== '' ? shortPath(session.cwd, 2) : null;

  return (
    <div
      data-ui="transcript-empty-canvas"
      className="mx-auto flex w-full max-w-2xl min-w-0 flex-col items-center gap-4 px-1 py-2 select-none"
    >
      <div className="flex w-full min-w-0 flex-col items-center gap-2.5 text-center">
        <DirijenMark size={36} />
        <h2 className="text-balance type-hero text-foreground">What would you like to work on?</h2>
        {session === undefined && branchLabel == null ? null : (
          <div className="flex max-w-full min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground">
            {session === undefined ? null : (
              <HarnessLabel adapterId={session.adapterId} size={13} className="max-w-full min-w-0 shrink" />
            )}
            {cwdLabel === null ? null : (
              <>
                {session === undefined ? null : (
                  <span aria-hidden="true" className="hidden @[520px]/thread:inline">
                    ·
                  </span>
                )}
                <span className="max-w-56 truncate font-medium text-foreground/80" title={session?.cwd}>
                  {cwdLabel}
                </span>
              </>
            )}
            {branchLabel == null ? null : (
              <>
                <span aria-hidden="true" className="hidden @[520px]/thread:inline">
                  ·
                </span>
                <span className="inline-flex items-center gap-1">
                  <GitBranch size={12} aria-hidden="true" />
                  <span>{branchLabel}</span>
                  {dirtyCount > 0 ? <span className="text-warning">{`· ${dirtyCount} modified`}</span> : null}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      <StarterPromptStrip
        starters={starters}
        busy={busy}
        onSelect={selectStarter}
        extraSlot={<Slot id="transcript.empty.starters" context={{ session, dirtyCount, busy }} />}
      />

      <div className="flex items-center gap-2 text-ui-xs text-muted-foreground/80 max-compact:hidden [@media(hover:none)]:hidden">
        {[
          ['@', 'mention file'],
          ['/', 'command'],
          ['⇧Tab', 'cycle mode'],
        ].map(([key, label], idx) => (
          <span key={key} className="inline-flex items-center gap-2">
            {idx > 0 ? <span aria-hidden="true">·</span> : null}
            <span className="inline-flex items-center gap-1">
              <Kbd>{key}</Kbd>
              <span>{label}</span>
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}
