import type { Session } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Overridable,
  Slot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Plus } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useSessionDropTarget } from '../sidebar/use-session-drop.ts';
import type { SplitCandidate } from './thread-header.tsx';

export interface GridSlotEntry {
  readonly slotIndex: number;
  readonly session: Session | null;
}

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
          className={cn(
            'flex h-full min-h-0 flex-col bg-background p-2 transition-colors',
            dropActive ? 'bg-primary/5' : '',
          )}
        >
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                data-ui="empty-pane-slot-trigger"
                data-slot-index={slotIndex}
                className={cn(
                  'h-full w-full flex-col items-center justify-center rounded-xl border border-dashed text-center font-normal whitespace-normal transition-colors',
                  compact ? 'min-h-16 gap-1.5 px-3 py-3' : 'min-h-24 gap-2 px-4 py-6',
                  dropActive
                    ? 'border-primary bg-primary/10 ring-2 ring-primary/60'
                    : 'border-border/80 bg-card/35 hover:border-ring/60 hover:bg-muted/35',
                )}
              >
                <span className="flex size-8 items-center justify-center rounded-lg border border-border/80 bg-background text-muted-foreground">
                  <Plus size={15} aria-hidden="true" />
                </span>
                <span className="flex flex-col items-center gap-0.5">
                  <span className="flex items-center gap-1.5 text-ui-sm font-medium text-foreground">
                    <Badge variant="outline" size="sm" className="font-mono tabular-nums">
                      {`Slot ${slotIndex + 1}`}
                    </Badge>
                    <span>Select session</span>
                  </span>
                  <span className="text-ui-2xs text-muted-foreground">
                    {compact
                      ? 'Tap to select a conversation'
                      : 'Click to choose or drag a conversation from the sidebar'}
                  </span>
                </span>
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
                  No unassigned conversations available in this workspace.
                </div>
              ) : (
                candidates.map((candidate) => (
                  <DropdownMenuItem
                    key={candidate.id}
                    data-ui="empty-slot-session-item"
                    data-session-id={candidate.id}
                    onSelect={() => onAssignSession?.(slotIndex, candidate.id)}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-ui-sm">{candidate.title}</span>
                      <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">
                        {candidate.adapterId}
                      </span>
                    </div>
                  </DropdownMenuItem>
                ))
              )}
              <Slot
                id="pane.emptySlot.options"
                context={{ slotIndex, compact, candidates, onAssignSession }}
              />
            </DropdownMenuContent>
          </DropdownMenu>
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
      className={cn('relative h-full min-h-0', dropActive ? 'ring-2 ring-inset ring-primary/70' : '')}
    >
      {children}
    </section>
  );
}
