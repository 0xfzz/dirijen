import { ArrowsIn, ArrowsOut, X } from '@phosphor-icons/react';
import { StatusBadge } from '@/components/status-badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import type { AttentionRequest, Message, Session, Workspace } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import type { RightPanelId } from './panel-pins.ts';
import { defaultInspectorPanelRegistry, type InspectorPanelRegistry } from './panels/registry.tsx';

export type InspectorTab = RightPanelId;

interface DetailPanelProps {
  session: Session | undefined;
  workspace: Workspace | undefined;
  messages?: readonly Message[] | undefined;
  pending: readonly AttentionRequest[];
  open?: boolean;
  tab?: InspectorTab;
  maximized?: boolean | undefined;
  registry?: InspectorPanelRegistry;
  onToggleMaximize?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  onOpenPolicy?: (() => void) | undefined;
}

/**
 * Single-purpose right panel: delegates rendering of the currently selected
 * panel plugin (Files, Changes, Details, Tools, Logs, or custom plugins) cleanly.
 */
export function DetailPanel({
  session,
  workspace,
  messages,
  pending,
  open = true,
  tab = 'overview',
  maximized = false,
  registry = defaultInspectorPanelRegistry,
  onToggleMaximize,
  onClose,
  onOpenPolicy,
}: DetailPanelProps) {
  const { client } = useApp();

  const activeTab: InspectorTab = registry.resolveActiveId(tab, session !== undefined);
  const plugin = registry.get(activeTab) ?? registry.plugins[0];

  const waiting = session === undefined ? [] : pending.filter((request) => request.sessionId === session.id);
  const badgeCount = plugin?.badgeCount?.({ waitingCount: waiting.length }) ?? 0;

  return (
    <aside
      aria-label="Inspector"
      data-panel-active={activeTab}
      className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground" aria-hidden="true">
            {plugin?.renderIcon(15) ?? null}
          </span>
          <span className="truncate text-ui-lg font-semibold">{plugin?.title ?? ''}</span>
          {badgeCount > 0 ? (
            <StatusBadge tone="warning" className="shrink-0">
              {`${badgeCount} waiting`}
            </StatusBadge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onToggleMaximize === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={maximized ? 'Restore panel width' : 'Expand panel'}
              title={maximized ? 'Restore chat beside panel' : 'Expand panel'}
              aria-pressed={maximized}
              onClick={onToggleMaximize}
              className="text-muted-foreground touch-or-compact:min-h-8 touch-or-compact:min-w-8 hover:text-foreground"
            >
              {maximized ? (
                <ArrowsIn size={15} aria-hidden="true" />
              ) : (
                <ArrowsOut size={15} aria-hidden="true" />
              )}
            </Button>
          )}
          {onClose === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Close inspector"
              title="Close panel"
              onClick={onClose}
              className="text-muted-foreground touch-or-compact:min-h-8 touch-or-compact:min-w-8 hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {plugin?.renderBody({
          client,
          session,
          workspace,
          messages,
          pending,
          waiting,
          open,
          onOpenPolicy,
        }) ?? null}
      </div>
    </aside>
  );
}
