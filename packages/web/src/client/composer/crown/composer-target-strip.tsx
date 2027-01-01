import { resolveScopedCapability, TextBufferCapabilityToken } from '@dirijen/web-sdk/client';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  defineSurface,
  Kbd,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, Check } from '@phosphor-icons/react';
import type { WorkspacePaneSummary } from '../../thread/workspace-pane-bar.tsx';

export const ComposerTargetStrip = defineSurface('composer.targetStrip', ComposerTargetStripView);

/** Persistent split-composer target; on touch it reads “To: #N · title”. */
function ComposerTargetStripView({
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

  return (
    <div
      data-ui="composer-target-strip"
      data-no-swipe="true"
      className="flex min-w-0 justify-center select-none"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="chip"
            size="chip"
            shape="pill"
            aria-label={`Composer target: pane ${activeIndex + 1}, ${active.title}`}
            data-ui="composer-target-trigger"
            className={cn(
              'h-6.75 max-w-full gap-1 bg-card px-3.5 text-subtle-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/15 focus-visible:outline-none',
              compact && 'h-11 max-w-full text-foreground',
            )}
          >
            <span className="shrink-0 tabular-nums">
              {compact ? `To: #${activeIndex + 1} · ` : `Sending to: ${activeIndex + 1} · `}
            </span>
            <span className="min-w-0 truncate">{active.title}</span>
            <CaretDown size={12} className="shrink-0" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuPortal>
          <DropdownMenuContent
            side="top"
            align="center"
            className="max-h-72 w-72 popover-max-w overflow-y-auto"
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
                <span className="w-3 shrink-0 text-ui-xs text-muted-foreground tabular-nums">{idx + 1}</span>
                <span className="min-w-0 flex-1 truncate">{pane.title}</span>
                <Kbd className="shrink-0 [@media(hover:none)]:hidden">{`Alt+${idx + 1}`}</Kbd>
                {pane.session.id === activeId ? (
                  <Check size={13} className="shrink-0 text-primary" aria-hidden="true" />
                ) : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenuPortal>
      </DropdownMenu>
    </div>
  );
}
