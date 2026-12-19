import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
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
import { useEffect, useRef } from 'react';
import { useCoordinationLineage } from '../coordination/use-coordination-lineage.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { useApp } from '../hooks/app-context.tsx';
import { openFileSignal, openGitDiffSignal } from '../lib/shell-signals.ts';
import { useThreadMessages } from '../thread/thread-snapshot-store.ts';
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
  messages: explicitMessages,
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
  const liveMessages = useThreadMessages(session?.id, open && explicitMessages === undefined);
  const messages = explicitMessages ?? liveMessages;
  const compact = useCompactViewport();
  const activeTabRef = useRef<HTMLButtonElement | null>(null);
  const { client } = useApp();
  const coordinationLineage = useCoordinationLineage();
  const sessionMeta = session !== undefined ? coordinationLineage.bySessionId.get(session.id) : undefined;
  const coordinationPendingCount =
    sessionMeta !== undefined
      ? (coordinationLineage.blockedByRootId.get(sessionMeta.participant.rootId) ?? 0)
      : 0;
  const liveRegistry = useInspectorPanelRegistry();
  const registry = explicitRegistry ?? liveRegistry;

  const activeTab: InspectorTab = registry.resolveActiveId(tab, session !== undefined);
  const plugin = registry.get(activeTab) ?? registry.plugins[0];

  useEffect(() => {
    void activeTab;
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  useEffect(() => {
    const unsubFile = openFileSignal.subscribe(() => {
      onSelectTab?.('files');
    });
    const unsubGit = openGitDiffSignal.subscribe(() => {
      onSelectTab?.('git');
    });
    return () => {
      unsubFile();
      unsubGit();
    };
  }, [onSelectTab]);

  const waiting = session === undefined ? [] : pending.filter((request) => request.sessionId === session.id);

  return (
    <aside
      aria-label="Inspector"
      data-panel-active={activeTab}
      className="@container/inspector flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground pt-[env(safe-area-inset-top)]"
    >
      {/*
        Keep the inspector tab strip on a single non-wrapping row with matching
        tab heights and `overflow-y-hidden touch-pan-x`, so WebKit/iOS Safari can
        scroll horizontally without ever vertically scrolling or clipping tabs.
      */}
      <div
        data-ui="inspector-header"
        className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-2.5 select-none touch-or-compact:h-12"
      >
        <Tabs
          value={activeTab}
          onValueChange={(next) => onSelectTab?.(next as InspectorTab)}
          className="min-w-0 flex-1 gap-0 overflow-hidden touch-or-compact:gap-0"
        >
          <TabsList
            variant="plain"
            aria-label="Inspector sections"
            data-ui="inspector-tabs"
            data-no-swipe="true"
            className="h-8 w-full flex-nowrap justify-start gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain touch-pan-x [mask-image:linear-gradient(to_right,black_calc(100%-0.75rem),transparent)] touch-or-compact:h-10"
          >
            {registry.plugins.map((entry) => {
              const disabled = entry.sessionOnly && session === undefined;
              const isSelected = entry.id === activeTab;
              const entryBadge =
                entry.badgeCount?.({
                  waitingCount: waiting.length,
                  coordinationPendingCount,
                }) ?? 0;
              return (
                <Tooltip key={entry.id}>
                  <TooltipTrigger asChild>
                    <TabsTrigger
                      ref={isSelected ? activeTabRef : undefined}
                      value={entry.id}
                      disabled={disabled}
                      data-ui="inspector-tab"
                      data-panel-id={entry.id}
                      aria-label={entryBadge > 0 ? `${entry.title} (${entryBadge} waiting)` : entry.title}
                      badge={
                        entryBadge > 0 ? (
                          <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-2xs">
                            {entryBadge}
                          </Badge>
                        ) : undefined
                      }
                      className={cn(
                        'h-7 min-h-0 shrink-0 gap-1 rounded-md px-1.5 py-1 text-ui-xs shadow-none touch-or-compact:h-10 touch-or-compact:min-h-10 touch-or-compact:px-2 dark:data-[state=active]:bg-sidebar-accent',
                        isSelected
                          ? 'bg-sidebar-accent text-foreground font-medium'
                          : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground',
                      )}
                    >
                      <span className="shrink-0" aria-hidden="true">
                        {entry.renderIcon(14)}
                      </span>
                      <span className="max-w-24 truncate">{entry.title}</span>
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
              compact={compact}
              input={{
                id: `inspector:${activeTab}`,
                domain: 'inspector.section',
                kind: activeTab,
                surface: 'inspector',
                payload: { session, workspace, messages, pending, waiting, open },
                context: {
                  ...(session !== undefined ? { session } : {}),
                  ...(workspace !== undefined ? { workspace } : {}),
                  compact,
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
                  onClose,
                }) ?? null
              }
            />
          )}
        />
      </div>
    </aside>
  );
}
