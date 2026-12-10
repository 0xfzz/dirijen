import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import {
  Button,
  Overridable,
  Slot,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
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
  onSelectTab?: ((tab: InspectorTab) => void) | undefined;
  onToggleMaximize?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  onOpenPolicy?: (() => void) | undefined;
}

/**
 * Right inspector panel: owns its own header tab strip (`Files`, `Changes`,
 * `Details`, `Tools`, `Logs`, and plugin panels) alongside expand/close actions.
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
  onSelectTab,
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

  return (
    <aside
      aria-label="Inspector"
      data-panel-active={activeTab}
      className="@container/inspector flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground pt-[env(safe-area-inset-top)]"
    >
      {/*
        A phone cannot fit every section label on one 28px row (five tabs are
        ~394px wide), so the strip WRAPS on compact instead of scrolling. A
        horizontal scroller sliced the first tab in half as soon as the active
        one was scrolled into view — a cut-off label reads as a rendering bug,
        not as "there is more to the right".
      */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-2.5 select-none touch-or-compact:h-auto touch-or-compact:min-h-11 touch-or-compact:py-1.5">
        <Tabs
          value={activeTab}
          onValueChange={(next) => onSelectTab?.(next as InspectorTab)}
          className="min-w-0 flex-1 gap-0 overflow-hidden touch-or-compact:gap-0"
        >
          <TabsList
            aria-label="Inspector sections"
            data-ui="inspector-tabs"
            className="h-7 w-full justify-start gap-0.5 overflow-x-auto bg-transparent p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [mask-image:linear-gradient(to_right,black_calc(100%-0.75rem),transparent)] touch-or-compact:h-auto touch-or-compact:flex-wrap touch-or-compact:[mask-image:none]"
          >
            {registry.plugins.map((entry) => {
              const disabled = entry.sessionOnly && session === undefined;
              const isSelected = entry.id === activeTab;
              const entryBadge = entry.badgeCount?.({ waitingCount: waiting.length }) ?? 0;
              return (
                <Tooltip key={entry.id}>
                  <TooltipTrigger asChild>
                    <TabsTrigger
                      value={entry.id}
                      disabled={disabled}
                      data-ui="inspector-tab"
                      data-panel-id={entry.id}
                      aria-label={entry.title}
                      className={cn(
                        'h-7 min-h-0 shrink-0 gap-1 rounded-md px-1.5 py-1 text-ui-xs shadow-none coarse:min-h-8 dark:data-[state=active]:bg-sidebar-accent',
                        isSelected
                          ? 'bg-sidebar-accent text-foreground font-medium'
                          : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground',
                      )}
                    >
                      <span className="shrink-0" aria-hidden="true">
                        {entry.renderIcon(14)}
                      </span>
                      <span className="max-w-24 truncate">{entry.title}</span>
                      {entryBadge > 0 ? (
                        <span className="inline-flex size-4 items-center justify-center rounded-full bg-warning text-ui-2xs font-semibold text-warning-foreground">
                          {entryBadge}
                        </span>
                      ) : null}
                    </TabsTrigger>
                  </TooltipTrigger>
                  <TooltipContent>
                    {disabled ? `${entry.title} (select a chat first)` : entry.title}
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </TabsList>
        </Tabs>
        <div className="flex shrink-0 items-center gap-0.5">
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
              className="size-7 text-muted-foreground hover:text-foreground"
            >
              {maximized ? (
                <ArrowsIn size={14} aria-hidden="true" />
              ) : (
                <ArrowsOut size={14} aria-hidden="true" />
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
              className="size-7 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
            >
              <X size={14} aria-hidden="true" />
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
