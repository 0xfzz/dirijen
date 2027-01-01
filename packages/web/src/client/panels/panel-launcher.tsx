import {
  Button,
  defineSurface,
  StatusDot,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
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

export const PanelLauncher = defineSurface('inspector.launcher', PanelLauncherView);

/**
 * Stable header toggle control for the right inspector panel. Keeps a single
 * calm anchor button so opening/closing the inspector never shifts controls
 * under the pointer; full panel switching lives in `DetailPanel`'s vertical rail.
 */
function PanelLauncherView({ activePanel, waitingCount = 0, onToggle }: PanelLauncherProps) {
  const inspectorOpen = activePanel !== null;
  const inspectorTarget: RightPanelId = activePanel ?? 'overview';

  return (
    <div
      className="flex items-center gap-0.5 touch-or-compact:gap-1.5"
      role="toolbar"
      aria-label="Right panel controls"
      data-ui="panel-launcher"
    >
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
              'relative size-7 rounded-md text-muted-foreground hover:text-foreground touch-or-compact:size-11',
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
