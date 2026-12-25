import { Button, StatusDot, Tooltip, TooltipContent, TooltipTrigger } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { SidebarSimple } from '@phosphor-icons/react';
import type { RightPanelId } from './panel-pins.ts';
import { type InspectorPanelRegistry, useInspectorPanelRegistry } from './registry.tsx';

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
  const panel = registry.get(id);
  // Unknown/contributed-without-metadata panel ids still get a visible glyph
  // instead of silently collapsing the launcher button.
  if (panel === undefined) return <SidebarSimple size={size} aria-hidden="true" />;
  return <>{panel.renderIcon(size)}</>;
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
 * Calm header toggle controls for the right inspector panel: direct `Files`
 * and `Changes` shortcuts on desktop plus the single `Inspector` toggle button.
 * Full panel tab switching (`Files`, `Changes`, `Details`, `Tools`, `Logs`, and
 * plugin panels) lives inside `DetailPanel`'s own header.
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
  const inspectorOpen = activePanel !== null;
  const inspectorTarget: RightPanelId = activePanel ?? 'overview';

  // Pins are declared by the panels themselves (`pin` on the plugin spec), so a
  // plugin can add a header shortcut without this component learning its id.
  const pins =
    hasSession && !inspectorOpen
      ? [...registry.plugins]
          .filter((panel) => panel.pin !== undefined && (!panel.sessionOnly || hasSession))
          .sort((a, b) => (a.pin?.order ?? 0) - (b.pin?.order ?? 0))
      : [];

  return (
    <div
      className="flex items-center gap-0.5 touch-or-compact:gap-1.5"
      role="toolbar"
      aria-label="Right panel controls"
      data-ui="panel-launcher"
    >
      {pins.map((panel) => (
        <span key={panel.id} className={compact ? panel.pin?.compactClassName : panel.pin?.className}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={panel.ariaLabel}
                aria-pressed={activePanel === panel.id}
                data-ui="panel-launcher-pin-btn"
                data-panel-id={panel.id}
                onClick={() => onToggle(panel.id)}
                className={cn(
                  'size-7 rounded-md touch-or-compact:size-9',
                  activePanel === panel.id
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {panel.renderIcon(15)}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{panel.title}</TooltipContent>
          </Tooltip>
        </span>
      ))}

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
            aria-pressed={inspectorOpen}
            data-ui="panel-launcher-pin-btn"
            data-panel-id="overview"
            onClick={() => onToggle(inspectorTarget)}
            className={cn(
              'relative size-7 rounded-md touch-or-compact:size-9',
              inspectorOpen ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <SidebarSimple size={15} className="-scale-x-100" aria-hidden="true" />
            {waitingCount > 0 ? (
              <StatusDot tone="warning" size="xs" className="absolute top-1 right-1" />
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {inspectorOpen
            ? 'Hide inspector'
            : waitingCount > 0
              ? `Show inspector (${waitingCount} waiting)`
              : 'Show inspector'}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
