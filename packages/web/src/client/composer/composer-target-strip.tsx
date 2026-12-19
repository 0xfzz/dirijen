import { resolveScopedCapability, TextBufferCapabilityToken } from '@dirijen/web-sdk/client';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  Kbd,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, Check } from '@phosphor-icons/react';
import type { WorkspacePaneSummary } from '../thread/workspace-pane-bar.tsx';

/**
 * Integrated inside the composer's top tray when multiple panes are open so users
 * see and switch the active target pane without adding an extra external strip.
 */
export function ComposerTargetStrip({
  panes,
  activeId,
  compact = false,
  onSelectTarget,
}: {
  readonly panes: readonly WorkspacePaneSummary[];
  readonly activeId: string | null;
  readonly compact?: boolean | undefined;
  readonly onSelectTarget: (sessionId: string) => void;
}) {
  if (panes.length <= 1) return null;

  const activeIndex = Math.max(
    0,
    panes.findIndex((pane) => pane.session.id === activeId),
  );
  const active = panes[activeIndex] ?? panes[0];
  if (active === undefined) return null;
  const keepComposerFocus = (event: React.PointerEvent): void => {
    // Touch focus views must keep the textarea focused while switching targets.
    event.preventDefault();
  };

  return (
    <div
      data-ui="composer-target-strip"
      data-no-swipe="true"
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <span className="shrink-0 text-ui-xs text-muted-foreground/80">To</span>
      {compact ? (
        <div className="inline-flex min-w-0 items-center gap-0.5">
          {panes.map((pane, idx) => {
            const isTarget = pane.session.id === activeId;
            return (
              <Button
                key={pane.session.id}
                type="button"
                size="xs"
                variant="ghost"
                aria-pressed={isTarget}
                title={`Send messages to ${pane.title} (Alt+${idx + 1})`}
                data-ui="composer-target-pill"
                data-target-session-id={pane.session.id}
                onPointerDown={keepComposerFocus}
                onClick={() => onSelectTarget(pane.session.id)}
                className={cn(
                  'h-7 max-w-40 shrink-0 gap-1 rounded-md px-2 text-ui-xs font-normal touch-or-compact:h-9',
                  isTarget
                    ? 'bg-background font-medium text-foreground shadow-elev-1 hover:bg-background'
                    : 'text-muted-foreground hover:bg-background/60 hover:text-foreground',
                )}
              >
                <span
                  className={cn(
                    'font-mono tabular-nums',
                    isTarget ? 'text-brand' : 'text-muted-foreground/75',
                  )}
                >
                  {idx + 1}
                </span>
                <span className="truncate">{pane.title}</span>
              </Button>
            );
          })}
        </div>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label="Composer target conversation"
              data-ui="composer-target-trigger"
              className="h-7 min-w-0 max-w-52 gap-1 rounded-md bg-background px-2 text-ui-xs font-medium text-foreground shadow-elev-1 touch-or-compact:h-9"
            >
              <span className="shrink-0 font-mono text-brand tabular-nums">{activeIndex + 1}</span>
              <span className="min-w-0 truncate">{active.title}</span>
              <CaretDown size={11} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="start"
              className="max-h-72 w-[min(18rem,calc(100vw-24px))] overflow-y-auto"
              onCloseAutoFocus={(event) => {
                const editor = resolveScopedCapability(TextBufferCapabilityToken, { surface: 'composer' });
                if (editor !== undefined) {
                  event.preventDefault();
                  editor.focus();
                }
              }}
            >
              {panes.map((pane, idx) => (
                <DropdownMenuItem
                  key={pane.session.id}
                  data-ui="composer-target-pill"
                  data-target-session-id={pane.session.id}
                  onSelect={() => onSelectTarget(pane.session.id)}
                >
                  <span className="w-3 shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
                    {idx + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{pane.title}</span>
                  <Kbd className="shrink-0">{`Alt+${idx + 1}`}</Kbd>
                  {pane.session.id === activeId ? (
                    <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      )}
    </div>
  );
}
