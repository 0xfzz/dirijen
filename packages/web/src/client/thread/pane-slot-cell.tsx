import type { Session } from '@dirijen/web-sdk';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Overridable,
  Slot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsDownUp, CaretDown, Plus } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { HarnessLabel } from '../lib/harness-meta.tsx';
import { useSessionDropTarget } from '../sidebar/use-session-drop.ts';
import { SplitCandidateMenuItems } from './split-candidate-items.tsx';
import type { SplitCandidate } from './thread-header.tsx';

export interface GridSlotEntry {
  readonly slotIndex: number;
  readonly session: Session | null;
}

const MAX_INLINE_QUICK_PICKS = 3;

export function EmptyPaneSlot({
  slotIndex,
  compact = false,
  candidates,
  onAssignSession,
}: {
  readonly slotIndex: number;
  readonly compact?: boolean | undefined;
  readonly candidates: readonly SplitCandidate[];
  readonly onAssignSession?: ((slotIndex: number, sessionId: string) => void) | undefined;
}) {
  const { dropActive, dropProps } = useSessionDropTarget((payload) => {
    onAssignSession?.(slotIndex, payload.sessionId);
  });

  const quickPicks = candidates.slice(0, MAX_INLINE_QUICK_PICKS);

  return (
    <Overridable
      id="pane.emptySlot"
      props={{ slotIndex, compact, candidates, onAssignSession }}
      fallback={() => (
        <section
          aria-label={`Empty grid slot ${slotIndex + 1}`}
          data-ui="empty-pane-slot"
          data-slot-index={slotIndex}
          data-drop-target={dropActive ? 'true' : undefined}
          {...dropProps}
          className="relative flex h-full min-h-0 flex-col items-center justify-center overflow-y-auto bg-muted/15 p-3 @[440px]/thread:p-4"
        >
          {dropActive ? (
            <div
              aria-hidden="true"
              data-ui="pane-drop-overlay"
              className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-1.5 bg-brand-soft/85 p-4 text-center ring-2 ring-inset ring-brand backdrop-blur-[1px]"
            >
              <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-background/95 px-3 py-1 text-ui-xs font-medium text-foreground shadow-elev-1">
                <ArrowsDownUp size={13} className="text-brand" aria-hidden="true" />
                {`Drop to open in Slot ${slotIndex + 1}`}
              </span>
            </div>
          ) : null}

          <div
            className={cn('my-auto flex w-full max-w-xs flex-col select-none', compact ? 'gap-1.5' : 'gap-2')}
          >
            <div className="flex items-center gap-1.5 px-2">
              <span className="font-mono text-ui-2xs text-muted-foreground/70 tabular-nums">
                {`${slotIndex + 1}`}
              </span>
              <span className="truncate text-ui-xs font-medium text-muted-foreground">Open conversation</span>
            </div>

            {quickPicks.length > 0 && onAssignSession !== undefined ? (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="Recent conversations">
                {quickPicks.map((candidate) => (
                  <li key={candidate.id}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-ui="empty-slot-quick-pick"
                      data-session-id={candidate.id}
                      onClick={() => onAssignSession(slotIndex, candidate.id)}
                      className="h-7 w-full justify-between gap-2 rounded-md px-2 text-left font-normal text-muted-foreground touch-or-compact:h-11 coarse:before:hidden hover:bg-muted/60 hover:text-foreground"
                    >
                      <span className="min-w-0 flex-1 truncate text-ui-xs text-foreground/90">
                        {candidate.title}
                      </span>
                      <span
                        title={`Harness id: ${candidate.adapterId}`}
                        className="inline-flex shrink-0 items-center gap-1 text-ui-2xs text-muted-foreground/70"
                      >
                        <HarnessLabel adapterId={candidate.adapterId} size={12} />
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant={quickPicks.length > 0 ? 'ghost' : 'secondary'}
                  size="xs"
                  data-ui="empty-pane-slot-trigger"
                  data-slot-index={slotIndex}
                  className={cn(
                    'h-7 w-full justify-start gap-1.5 rounded-md px-2 text-ui-xs font-normal touch-or-compact:h-11 coarse:before:hidden',
                    quickPicks.length > 0
                      ? 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                      : 'justify-center font-medium text-foreground',
                  )}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span className="flex-1 truncate text-left">
                    {candidates.length > quickPicks.length
                      ? `Browse all (${candidates.length})`
                      : 'Select conversation'}
                  </span>
                  <CaretDown size={11} className="shrink-0 text-muted-foreground/75" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="center"
                className="max-h-72 w-[min(18rem,calc(100vw-24px))] overflow-y-auto"
              >
                <DropdownMenuLabel className="text-ui-2xs text-muted-foreground">
                  {`Assign conversation to Slot ${slotIndex + 1}`}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {candidates.length === 0 ? (
                  <div className="px-2 py-3 text-center text-ui-xs text-muted-foreground">
                    No unassigned conversations available.
                  </div>
                ) : (
                  <SplitCandidateMenuItems
                    candidates={candidates}
                    itemDataUi="empty-slot-session-item"
                    onSelect={(sessionId) => onAssignSession?.(slotIndex, sessionId)}
                  />
                )}
                <Slot
                  id="pane.emptySlot.options"
                  context={{ slotIndex, compact, candidates, onAssignSession }}
                />
              </DropdownMenuContent>
            </DropdownMenu>

            {compact ? null : (
              <p className="m-0 px-2 text-ui-2xs text-muted-foreground/60">Or drag a chat from the sidebar</p>
            )}
          </div>
        </section>
      )}
    />
  );
}

export function FilledDropCell({
  slotIndex,
  onAssignSession,
  children,
}: {
  readonly slotIndex: number;
  readonly onAssignSession?: ((slotIndex: number, sessionId: string) => void) | undefined;
  readonly children: ReactNode;
}) {
  const { dropActive, dropProps } = useSessionDropTarget((payload) => {
    onAssignSession?.(slotIndex, payload.sessionId);
  });

  return (
    <section
      aria-label={`Pane slot ${slotIndex + 1}`}
      data-slot-index={slotIndex}
      data-drop-target={dropActive ? 'true' : undefined}
      {...dropProps}
      className="relative h-full min-h-0"
    >
      {children}
      {dropActive ? (
        <div
          aria-hidden="true"
          data-ui="pane-drop-overlay"
          className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-brand-soft/80 p-4 text-center ring-2 ring-inset ring-brand backdrop-blur-[1px]"
        >
          <span className="inline-flex items-center gap-1.5 rounded-full border border-brand/40 bg-background/95 px-3 py-1 text-ui-xs font-medium text-foreground shadow-elev-1">
            <ArrowsDownUp size={13} className="text-brand" aria-hidden="true" />
            {`Drop to replace Slot ${slotIndex + 1}`}
          </span>
        </div>
      ) : null}
    </section>
  );
}
