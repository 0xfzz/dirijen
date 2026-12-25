import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Overridable,
  Separator,
  Slot,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsIn, ArrowsOut, CaretDown, Check, X } from '@phosphor-icons/react';
import { Fragment, useEffect, useRef } from 'react';
import { useCoordinationLineage } from '../coordination/use-coordination-lineage.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { useApp } from '../hooks/app-context.tsx';
import { InspectorPanelTemplate } from '../templates/index.ts';
import { useThreadMessages } from '../thread/thread-snapshot-store.ts';
import type { RightPanelId } from './panel-pins.ts';
import { subscribePanelSignals } from './panel-signals.ts';
import { type InspectorPanelRegistry, useInspectorPanelRegistry } from './registry.tsx';

export type InspectorTab = RightPanelId;

const CORE_PANEL_IDS = new Set<string>(['files', 'git', 'overview', 'agents']);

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
 * Right inspector panel: uses a docked vertical icon rail + clean title header
 * on desktop (scalable to 10+ built-in and plugin panels) and a compact panel
 * switcher dropdown on mobile/compact sheets.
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

  // Backwards-compatible alias: merged `tools` resolves to `overview` (Session).
  const normalizedTab: InspectorTab = tab === 'tools' ? 'overview' : tab;
  const activeTab: InspectorTab = registry.resolveActiveId(normalizedTab, session !== undefined);
  const plugin = registry.get(activeTab) ?? registry.plugins[0];

  useEffect(() => {
    void activeTab;
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  useEffect(
    () =>
      subscribePanelSignals(registry.plugins, (panelId) => {
        onSelectTab?.((panelId === 'tools' ? 'overview' : panelId) as InspectorTab);
      }),
    [onSelectTab, registry],
  );

  const waiting = session === undefined ? [] : pending.filter((request) => request.sessionId === session.id);

  const corePanels = registry.plugins.filter((entry) => CORE_PANEL_IDS.has(entry.id));
  const secondaryPanels = registry.plugins.filter((entry) => !CORE_PANEL_IDS.has(entry.id));
  const badgeFor = (entry: (typeof registry.plugins)[number]): number =>
    entry.badgeCount?.({
      waitingCount: waiting.length,
      coordinationPendingCount,
    }) ?? 0;

  const activeBadge = plugin === undefined ? 0 : badgeFor(plugin);

  const renderRailButton = (entry: (typeof registry.plugins)[number]) => {
    const disabled = entry.sessionOnly && session === undefined;
    const isSelected = entry.id === activeTab;
    const entryBadge = badgeFor(entry);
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
            className={cn(
              'relative size-8 min-h-8 shrink-0 rounded-md p-0 shadow-none dark:data-[state=active]:bg-sidebar-accent',
              isSelected
                ? 'bg-sidebar-accent text-foreground'
                : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground',
            )}
          >
            <span className="shrink-0" aria-hidden="true">
              {entry.renderIcon(16)}
            </span>
            {entryBadge > 0 ? (
              <Badge
                variant="warning"
                size="count"
                className="pointer-events-none absolute -top-0.5 -right-0.5 h-3.5 min-w-3.5 px-0.5 text-ui-xs"
              >
                {entryBadge}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TooltipTrigger>
        <TooltipContent side="left">
          {disabled ? `${entry.title} (select a chat first)` : entry.title}
        </TooltipContent>
      </Tooltip>
    );
  };

  const rail = compact ? undefined : (
    <>
      {corePanels.map(renderRailButton)}
      {corePanels.length > 0 && secondaryPanels.length > 0 ? (
        <Separator className="my-1 w-5 bg-sidebar-border" />
      ) : null}
      {secondaryPanels.map(renderRailButton)}
    </>
  );

  const headerTitle = compact ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-ui="inspector-switcher"
          className="h-8 max-w-full gap-1.5 px-2 text-ui-sm font-medium text-foreground touch-or-compact:h-9"
        >
          <span className="shrink-0 text-muted-foreground" aria-hidden="true">
            {plugin?.renderIcon(15)}
          </span>
          <span className="truncate">{plugin?.title ?? 'Inspector'}</span>
          {activeBadge > 0 ? (
            <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
              {activeBadge}
            </Badge>
          ) : null}
          <CaretDown size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        {corePanels.map((entry) => {
          const disabled = entry.sessionOnly && session === undefined;
          const isSelected = entry.id === activeTab;
          const entryBadge = badgeFor(entry);
          return (
            <DropdownMenuItem
              key={entry.id}
              disabled={disabled}
              data-ui="inspector-tab"
              data-panel-id={entry.id}
              onSelect={() => onSelectTab?.(entry.id as InspectorTab)}
            >
              <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                {entry.renderIcon(15)}
              </span>
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              {entryBadge > 0 ? (
                <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
                  {entryBadge}
                </Badge>
              ) : null}
              {isSelected ? (
                <Check size={14} className="shrink-0 text-foreground" aria-hidden="true" />
              ) : null}
            </DropdownMenuItem>
          );
        })}
        {corePanels.length > 0 && secondaryPanels.length > 0 ? <DropdownMenuSeparator /> : null}
        {secondaryPanels.map((entry) => {
          const disabled = entry.sessionOnly && session === undefined;
          const isSelected = entry.id === activeTab;
          const entryBadge = badgeFor(entry);
          return (
            <Fragment key={entry.id}>
              <DropdownMenuItem
                disabled={disabled}
                data-ui="inspector-tab"
                data-panel-id={entry.id}
                onSelect={() => onSelectTab?.(entry.id as InspectorTab)}
              >
                <span className="shrink-0 text-muted-foreground" aria-hidden="true">
                  {entry.renderIcon(15)}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                {entryBadge > 0 ? (
                  <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
                    {entryBadge}
                  </Badge>
                ) : null}
                {isSelected ? (
                  <Check size={14} className="shrink-0 text-foreground" aria-hidden="true" />
                ) : null}
              </DropdownMenuItem>
            </Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <div className="flex min-w-0 items-center gap-2 px-1">
      <span className="shrink-0 text-muted-foreground" aria-hidden="true">
        {plugin?.renderIcon(15)}
      </span>
      <span className="truncate type-label text-foreground">{plugin?.title ?? 'Inspector'}</span>
      {activeBadge > 0 ? (
        <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
          {activeBadge}
        </Badge>
      ) : null}
    </div>
  );

  const actions = (
    <>
      <Slot
        id="inspector.header"
        context={{ session, workspace, tab: activeTab }}
        className="flex items-center gap-1"
      />
      {onToggleMaximize === undefined ? null : maximized ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Restore panel width"
          title="Restore chat beside panel"
          aria-pressed={maximized}
          onClick={onToggleMaximize}
          className="h-7 gap-1 px-2 text-ui-xs text-foreground"
        >
          <ArrowsIn size={13} aria-hidden="true" />
          <span>Restore split</span>
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Expand panel"
          title="Expand panel"
          aria-pressed={maximized}
          onClick={onToggleMaximize}
          className="size-7 text-muted-foreground hover:text-foreground"
        >
          <ArrowsOut size={14} aria-hidden="true" />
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
    </>
  );

  return (
    <InspectorPanelTemplate
      activeTab={activeTab}
      onSelectTab={(next) => onSelectTab?.(next as InspectorTab)}
      headerTitle={headerTitle}
      rail={rail}
      actions={actions}
    >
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
    </InspectorPanelTemplate>
  );
}
