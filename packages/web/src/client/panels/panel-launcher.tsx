import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check, PushPin, SidebarSimple } from '@phosphor-icons/react';
import { useState } from 'react';
import {
  COMPACT_PIN_LIMIT,
  loadPinnedPanels,
  MAX_PINNED_PANELS,
  PIN_LIMIT_MESSAGE,
  pinRightPanel,
  type RightPanelId,
  savePinnedPanels,
  unpinRightPanel,
  visiblePinnedPanels,
} from './panel-pins.ts';
import {
  type InspectorPanelPlugin,
  type InspectorPanelRegistry,
  useInspectorPanelRegistry,
} from './registry.tsx';

export function RightPanelIcon({
  id,
  size = 15,
  registry: explicitRegistry,
}: {
  id: RightPanelId;
  size?: number;
  registry?: InspectorPanelRegistry;
}) {
  const liveRegistry = useInspectorPanelRegistry();
  const registry = explicitRegistry ?? liveRegistry;
  return <>{registry.get(id)?.renderIcon(size) ?? null}</>;
}

interface PanelLauncherProps {
  hasSession: boolean;
  activePanel: RightPanelId | null;
  waitingCount?: number;
  compact?: boolean;
  registry?: InspectorPanelRegistry;
  onToggle: (id: RightPanelId) => void;
}

/**
 * Top-bar launcher for the single-occupancy right panel:
 * renders up to 3 pinned icon buttons followed by a `⋯` menu for opening any
 * panel and pinning/unpinning items on the top bar.
 */
export function PanelLauncher({
  hasSession,
  activePanel,
  waitingCount = 0,
  compact = false,
  registry: explicitRegistry,
  onToggle,
}: PanelLauncherProps) {
  const liveRegistry = useInspectorPanelRegistry();
  const registry = explicitRegistry ?? liveRegistry;
  const panels: readonly InspectorPanelPlugin<RightPanelId>[] = registry.plugins;
  const [pinnedIds, setPinnedIds] = useState<RightPanelId[]>(() => loadPinnedPanels(undefined, panels));
  const [pinError, setPinError] = useState<string | null>(null);

  const railLimit = compact ? COMPACT_PIN_LIMIT : MAX_PINNED_PANELS;
  const railEntries = visiblePinnedPanels(pinnedIds, hasSession, activePanel, railLimit, panels);
  const pinnedSet = new Set(pinnedIds);
  const maxedOut = pinnedIds.length >= MAX_PINNED_PANELS;

  // Highlight `⋯` when the open panel is not visible on the icon rail (e.g., unpinned or mobile overflow).
  const activeIdx = activePanel === null ? -1 : railEntries.findIndex((entry) => entry.id === activePanel);
  const unpinnedActive = activePanel !== null && activeIdx < 0;

  const handlePinToggle = (id: RightPanelId): void => {
    if (pinnedSet.has(id)) {
      const next = unpinRightPanel(pinnedIds, id, panels);
      setPinnedIds(next);
      savePinnedPanels(next);
      setPinError(null);
      return;
    }
    const result = pinRightPanel(pinnedIds, id, panels);
    if (!result.ok) {
      setPinError(result.error);
      return;
    }
    setPinnedIds(result.pinned);
    savePinnedPanels(result.pinned);
    setPinError(null);
  };

  return (
    <div
      className="flex items-center gap-0.5 rounded-md bg-muted/45 p-0.5"
      role="toolbar"
      aria-label="Right panel controls"
      data-ui="panel-launcher"
    >
      {railEntries.map((entry, idx) => {
        const plugin = registry.get(entry.id);
        const active = entry.id === activePanel;
        const label = active && entry.activeAriaLabel ? entry.activeAriaLabel : entry.ariaLabel;
        const badgeCount = plugin?.badgeCount?.({ waitingCount }) ?? 0;
        const showWaiting = badgeCount > 0;
        const containerHideCls = compact
          ? idx >= 2
            ? 'hidden @[560px]/thread:inline-flex'
            : idx === 1
              ? 'hidden @[460px]/thread:inline-flex'
              : 'hidden @[240px]/thread:inline-flex'
          : idx >= 2
            ? 'hidden @[350px]/thread:inline-flex @[860px]/workspace:inline-flex'
            : idx === 1
              ? 'hidden @[280px]/thread:inline-flex @[780px]/workspace:inline-flex'
              : 'hidden @[240px]/thread:inline-flex @[700px]/workspace:inline-flex';
        return (
          <Tooltip key={entry.id}>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={active ? 'secondary' : 'ghost'}
                size="icon-sm"
                aria-label={label}
                aria-pressed={active}
                data-ui="panel-launcher-pin-btn"
                data-panel-id={entry.id}
                onClick={() => onToggle(entry.id)}
                className={cn(
                  'relative size-6.5 rounded-[5px] coarse:before:-inset-x-0.5',
                  containerHideCls,
                  active
                    ? 'bg-background text-foreground shadow-2xs ring-1 ring-border/70'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {plugin?.renderIcon(14) ?? null}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {`${entry.title} — ${entry.description}${showWaiting ? ` (${badgeCount} waiting)` : ''}`}
            </TooltipContent>
          </Tooltip>
        );
      })}

      <DropdownMenu
        onOpenChange={(open) => {
          if (open) setPinError(null);
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={unpinnedActive ? 'secondary' : 'ghost'}
                size="icon-sm"
                aria-label="More panels"
                aria-haspopup="menu"
                data-ui="panel-launcher-more"
                className={cn(
                  'relative size-6.5 rounded-[5px] coarse:before:-inset-x-0.5',
                  unpinnedActive
                    ? 'bg-background text-foreground shadow-2xs ring-1 ring-border/70'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <SidebarSimple size={14} className="-scale-x-100" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>Panels &amp; pin settings</TooltipContent>
        </Tooltip>

        <DropdownMenuContent
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="w-[min(19rem,calc(100vw-16px))]"
          data-ui="panel-launcher-menu"
        >
          <div className="flex items-center justify-between px-2 py-1.5">
            <DropdownMenuLabel className="p-0 text-ui-xs font-semibold text-foreground">
              Right panel
            </DropdownMenuLabel>
            <span className="text-ui-2xs text-muted-foreground tabular-nums">
              {`${pinnedIds.length}/${MAX_PINNED_PANELS} pinned`}
            </span>
          </div>
          <DropdownMenuSeparator />

          <div className="space-y-0.5">
            {panels.map((panel) => {
              const available = !panel.sessionOnly || hasSession;
              const active = panel.id === activePanel;
              const pinned = pinnedSet.has(panel.id);
              const pinDisabled = !pinned && maxedOut;
              const badgeCount = panel.badgeCount?.({ waitingCount }) ?? 0;
              return (
                <DropdownMenuGroup
                  key={panel.id}
                  className="flex items-center gap-1"
                  data-ui="panel-launcher-row"
                  data-panel-id={panel.id}
                >
                  <DropdownMenuItem
                    disabled={!available}
                    aria-label={panel.ariaLabel}
                    data-ui="panel-launcher-open"
                    data-panel-id={panel.id}
                    onSelect={() => {
                      if (available) onToggle(panel.id);
                    }}
                    className="min-w-0 flex-1 items-start gap-2.5 py-1.5"
                  >
                    <span className="mt-0.5 shrink-0 text-muted-foreground">{panel.renderIcon(15)}</span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-ui-sm font-medium">{panel.title}</span>
                        {badgeCount > 0 ? (
                          <span className="inline-flex size-4 items-center justify-center rounded-full bg-warning text-ui-2xs font-semibold text-warning-foreground">
                            {badgeCount}
                          </span>
                        ) : null}
                      </div>
                      <span className="truncate text-ui-xs font-normal text-muted-foreground">
                        {available ? panel.description : 'Select a conversation first'}
                      </span>
                    </div>
                    {active ? (
                      <Check size={14} className="mt-1 shrink-0 text-primary" aria-label="active" />
                    ) : null}
                  </DropdownMenuItem>

                  <DropdownMenuItem
                    aria-label={pinned ? `Unpin ${panel.title}` : `Pin ${panel.title}`}
                    data-ui="panel-launcher-pin-toggle"
                    data-panel-id={panel.id}
                    title={
                      pinned
                        ? `Unpin ${panel.title} from top bar`
                        : pinDisabled
                          ? PIN_LIMIT_MESSAGE
                          : `Pin ${panel.title} to top bar`
                    }
                    onSelect={(event) => {
                      event.preventDefault();
                      handlePinToggle(panel.id);
                    }}
                    className={cn('shrink-0 justify-center px-2 py-2', pinDisabled ? 'opacity-45' : '')}
                  >
                    <PushPin
                      size={14}
                      weight={pinned ? 'fill' : 'duotone'}
                      className={pinned ? 'text-primary' : 'text-muted-foreground'}
                      aria-hidden="true"
                    />
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              );
            })}
          </div>

          {pinError !== null ? (
            <>
              <DropdownMenuSeparator />
              <div className="px-2 py-1 text-ui-2xs text-destructive" role="status">
                {pinError}
              </div>
            </>
          ) : maxedOut ? (
            <>
              <DropdownMenuSeparator />
              <div className="px-2 py-1 text-ui-2xs text-muted-foreground">
                Up to 3 icons pinned. Click a filled pin to swap.
              </div>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
