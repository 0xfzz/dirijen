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
  IconButton,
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
import { type RefObject, useEffect, useRef } from 'react';
import { useCoordinationLineage } from '../coordination/use-coordination-lineage.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { useApp } from '../hooks/app-context.tsx';
import { InspectorPanelTemplate } from '../templates/index.ts';
import { useThreadMessages } from '../thread/thread-snapshot-store.ts';
import type { RightPanelId } from './panel-pins.ts';
import { subscribePanelSignals } from './panel-signals.ts';
import {
  type InspectorPanelPlugin,
  type InspectorPanelRegistry,
  useInspectorPanelRegistry,
} from './registry.tsx';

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

type PanelEntry = InspectorPanelPlugin<RightPanelId>;

function panelBadgeCount(entry: PanelEntry, waitingCount: number, coordinationPendingCount: number): number {
  return entry.badgeCount?.({ waitingCount, coordinationPendingCount }) ?? 0;
}

function InspectorRailButton({
  entry,
  activeTab,
  session,
  badge,
  activeTabRef,
}: {
  readonly entry: PanelEntry;
  readonly activeTab: InspectorTab;
  readonly session: Session | undefined;
  readonly badge: number;
  readonly activeTabRef: RefObject<HTMLButtonElement | null>;
}) {
  const disabled = entry.sessionOnly && session === undefined;
  const isSelected = entry.id === activeTab;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <TabsTrigger
          ref={isSelected ? activeTabRef : undefined}
          value={entry.id}
          disabled={disabled}
          data-ui="inspector-tab"
          data-panel-id={entry.id}
          aria-label={badge > 0 ? `${entry.title} (${badge} waiting)` : entry.title}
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
          {badge > 0 ? (
            <Badge
              variant="warning"
              size="count"
              className="pointer-events-none absolute -top-0.5 -right-0.5 h-3.5 min-w-3.5 px-0.5 text-ui-xs"
            >
              {badge}
            </Badge>
          ) : null}
        </TabsTrigger>
      </TooltipTrigger>
      <TooltipContent side="left">
        {disabled ? `${entry.title} (select a chat first)` : entry.title}
      </TooltipContent>
    </Tooltip>
  );
}

function InspectorRail({
  corePanels,
  secondaryPanels,
  activeTab,
  session,
  waitingCount,
  coordinationPendingCount,
  activeTabRef,
}: {
  readonly corePanels: readonly PanelEntry[];
  readonly secondaryPanels: readonly PanelEntry[];
  readonly activeTab: InspectorTab;
  readonly session: Session | undefined;
  readonly waitingCount: number;
  readonly coordinationPendingCount: number;
  readonly activeTabRef: RefObject<HTMLButtonElement | null>;
}) {
  const renderButton = (entry: PanelEntry) => (
    <InspectorRailButton
      key={entry.id}
      entry={entry}
      activeTab={activeTab}
      session={session}
      badge={panelBadgeCount(entry, waitingCount, coordinationPendingCount)}
      activeTabRef={activeTabRef}
    />
  );
  return (
    <>
      {corePanels.map(renderButton)}
      {corePanels.length > 0 && secondaryPanels.length > 0 ? (
        <Separator className="my-1 w-5 bg-sidebar-border" />
      ) : null}
      {secondaryPanels.map(renderButton)}
    </>
  );
}

function InspectorMenuItem({
  entry,
  activeTab,
  session,
  badge,
  onSelectTab,
}: {
  readonly entry: PanelEntry;
  readonly activeTab: InspectorTab;
  readonly session: Session | undefined;
  readonly badge: number;
  readonly onSelectTab: ((tab: InspectorTab) => void) | undefined;
}) {
  const disabled = entry.sessionOnly && session === undefined;
  const isSelected = entry.id === activeTab;
  return (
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
      {badge > 0 ? (
        <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
          {badge}
        </Badge>
      ) : null}
      {isSelected ? <Check size={14} className="shrink-0 text-foreground" aria-hidden="true" /> : null}
    </DropdownMenuItem>
  );
}

function InspectorSwitcher({
  plugin,
  activeBadge,
  corePanels,
  secondaryPanels,
  activeTab,
  session,
  waitingCount,
  coordinationPendingCount,
  onSelectTab,
}: {
  readonly plugin: PanelEntry | undefined;
  readonly activeBadge: number;
  readonly corePanels: readonly PanelEntry[];
  readonly secondaryPanels: readonly PanelEntry[];
  readonly activeTab: InspectorTab;
  readonly session: Session | undefined;
  readonly waitingCount: number;
  readonly coordinationPendingCount: number;
  readonly onSelectTab: ((tab: InspectorTab) => void) | undefined;
}) {
  return (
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
        {corePanels.map((entry) => (
          <InspectorMenuItem
            key={entry.id}
            entry={entry}
            activeTab={activeTab}
            session={session}
            badge={panelBadgeCount(entry, waitingCount, coordinationPendingCount)}
            onSelectTab={onSelectTab}
          />
        ))}
        {corePanels.length > 0 && secondaryPanels.length > 0 ? <DropdownMenuSeparator /> : null}
        {secondaryPanels.map((entry) => (
          <InspectorMenuItem
            key={entry.id}
            entry={entry}
            activeTab={activeTab}
            session={session}
            badge={panelBadgeCount(entry, waitingCount, coordinationPendingCount)}
            onSelectTab={onSelectTab}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function InspectorHeaderTitle({
  compact,
  plugin,
  activeBadge,
  corePanels,
  secondaryPanels,
  activeTab,
  session,
  waitingCount,
  coordinationPendingCount,
  onSelectTab,
}: {
  readonly compact: boolean;
  readonly plugin: PanelEntry | undefined;
  readonly activeBadge: number;
  readonly corePanels: readonly PanelEntry[];
  readonly secondaryPanels: readonly PanelEntry[];
  readonly activeTab: InspectorTab;
  readonly session: Session | undefined;
  readonly waitingCount: number;
  readonly coordinationPendingCount: number;
  readonly onSelectTab: ((tab: InspectorTab) => void) | undefined;
}) {
  if (compact) {
    return (
      <InspectorSwitcher
        plugin={plugin}
        activeBadge={activeBadge}
        corePanels={corePanels}
        secondaryPanels={secondaryPanels}
        activeTab={activeTab}
        session={session}
        waitingCount={waitingCount}
        coordinationPendingCount={coordinationPendingCount}
        onSelectTab={onSelectTab}
      />
    );
  }
  return (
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
}

function InspectorActions({
  session,
  workspace,
  activeTab,
  maximized,
  onToggleMaximize,
  onClose,
}: {
  readonly session: Session | undefined;
  readonly workspace: Workspace | undefined;
  readonly activeTab: InspectorTab;
  readonly maximized: boolean;
  readonly onToggleMaximize: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
}) {
  return (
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
        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label="Expand panel"
          aria-pressed={maximized}
          onClick={onToggleMaximize}
          className="size-7 text-muted-foreground hover:text-foreground"
        >
          <ArrowsOut size={14} aria-hidden="true" />
        </IconButton>
      )}
      {onClose === undefined ? null : (
        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label="Close inspector"
          onClick={onClose}
          className="size-7 text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      )}
    </>
  );
}

function InspectorPanelContent({
  client,
  session,
  workspace,
  messages,
  pending,
  waiting,
  open,
  activeTab,
  compact,
  plugin,
  onOpenPolicy,
  onClose,
}: {
  readonly client: ReturnType<typeof useApp>['client'];
  readonly session: Session | undefined;
  readonly workspace: Workspace | undefined;
  readonly messages: readonly Message[];
  readonly pending: readonly AttentionRequest[];
  readonly waiting: readonly AttentionRequest[];
  readonly open: boolean;
  readonly activeTab: InspectorTab;
  readonly compact: boolean;
  readonly plugin: PanelEntry | undefined;
  readonly onOpenPolicy: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
}) {
  return (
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
  );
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
  const activeBadge =
    plugin === undefined ? 0 : panelBadgeCount(plugin, waiting.length, coordinationPendingCount);

  return (
    <InspectorPanelTemplate
      activeTab={activeTab}
      onSelectTab={(next) => onSelectTab?.(next as InspectorTab)}
      headerTitle={
        <InspectorHeaderTitle
          compact={compact}
          plugin={plugin}
          activeBadge={activeBadge}
          corePanels={corePanels}
          secondaryPanels={secondaryPanels}
          activeTab={activeTab}
          session={session}
          waitingCount={waiting.length}
          coordinationPendingCount={coordinationPendingCount}
          onSelectTab={onSelectTab}
        />
      }
      rail={
        compact ? undefined : (
          <InspectorRail
            corePanels={corePanels}
            secondaryPanels={secondaryPanels}
            activeTab={activeTab}
            session={session}
            waitingCount={waiting.length}
            coordinationPendingCount={coordinationPendingCount}
            activeTabRef={activeTabRef}
          />
        )
      }
      actions={
        <InspectorActions
          session={session}
          workspace={workspace}
          activeTab={activeTab}
          maximized={maximized}
          onToggleMaximize={onToggleMaximize}
          onClose={onClose}
        />
      }
    >
      <InspectorPanelContent
        client={client}
        session={session}
        workspace={workspace}
        messages={messages}
        pending={pending}
        waiting={waiting}
        open={open}
        activeTab={activeTab}
        compact={compact}
        plugin={plugin}
        onOpenPolicy={onOpenPolicy}
        onClose={onClose}
      />
    </InspectorPanelTemplate>
  );
}
