import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import { Button, Overridable, Slot, StatusBadge } from '@dirijen/web-sdk/ui';
import { ArrowsIn, ArrowsOut, X } from '@phosphor-icons/react';
import { DisplayTarget } from '../display/adapter.tsx';
import { useApp } from '../hooks/app-context.tsx';
import type { RightPanelId } from './panel-pins.ts';
import { type InspectorPanelRegistry, useInspectorPanelRegistry } from './registry.tsx';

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
  registry: explicitRegistry,
  onToggleMaximize,
  onClose,
  onOpenPolicy,
}: DetailPanelProps) {
  const { client } = useApp();
  const liveRegistry = useInspectorPanelRegistry();
  const registry = explicitRegistry ?? liveRegistry;

  const activeTab: InspectorTab = registry.resolveActiveId(tab, session !== undefined);
  const plugin = registry.get(activeTab) ?? registry.plugins[0];

  const waiting = session === undefined ? [] : pending.filter((request) => request.sessionId === session.id);
  const badgeCount = plugin?.badgeCount?.({ waitingCount: waiting.length }) ?? 0;

  return (
    <aside
      aria-label="Inspector"
      data-panel-active={activeTab}
      className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground pt-[env(safe-area-inset-top)]"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3 select-none touch-or-compact:h-11">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground" aria-hidden="true">
            {plugin?.renderIcon(15) ?? null}
          </span>
          <span className="truncate text-ui-md font-semibold">{plugin?.title ?? ''}</span>
          {badgeCount > 0 ? (
            <StatusBadge tone="warning" className="shrink-0">
              {`${badgeCount} waiting`}
            </StatusBadge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Slot
            id="inspector.header"
            context={{ session, workspace, tab: activeTab }}
            className="flex items-center gap-1"
          />
          {onToggleMaximize === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={maximized ? 'Restore panel width' : 'Expand panel'}
              title={maximized ? 'Restore chat beside panel' : 'Expand panel'}
              aria-pressed={maximized}
              onClick={onToggleMaximize}
              className="text-muted-foreground hover:text-foreground"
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
              className="text-muted-foreground hover:text-foreground"
            >
              <X size={15} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        <Overridable
          id="inspector.panel"
          props={{ tab: activeTab, session, workspace }}
          fallback={() => (
            <DisplayTarget
              input={{
                id: `inspector:${activeTab}`,
                domain: 'inspector.section',
                kind: activeTab,
                surface: 'inspector',
                payload: { session, workspace, messages, pending, waiting, open },
                context: {
                  ...(session !== undefined ? { session } : {}),
                  ...(workspace !== undefined ? { workspace } : {}),
                  compact: false,
                },
              }}
              fallback={
                plugin?.renderBody({
                  client,
                  session,
                  workspace,
                  messages,
                  pending,
                  waiting,
                  open,
                  onOpenPolicy,
                }) ?? null
              }
            />
          )}
        />
      </div>
    </aside>
  );
}
