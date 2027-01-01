import type { AttentionRequest, Message, Session, Workspace } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
  Button,
  defineSurface,
  IconButton,
  Separator,
  Slot,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsIn, ArrowsOut, X } from '@phosphor-icons/react';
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

// Design rail order: the five core panels, a divider, then plugin-contributed panels.
const CORE_PANEL_IDS = ['overview', 'files', 'git', 'agents', 'logs'] as const;
const PANEL_SHORT_TITLES: Readonly<Record<string, string>> = {
  overview: 'Details',
  files: 'Files',
  git: 'Changes',
  agents: 'Agents',
  logs: 'Logs',
  tools: 'Details',
};

function panelShortTitle(entry: PanelEntry): string {
  return PANEL_SHORT_TITLES[entry.id] ?? entry.title;
}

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
  /** The panel is inside a sheet rather than a docked column. */
  readonly overlay?: boolean | undefined;
}

type PanelEntry = InspectorPanelPlugin<RightPanelId>;

/**
 * Brings the selected tab into view by scrolling its tab strip only. `scrollIntoView`
 * would also scroll every ancestor, which moves the page when the panel mounts inside one.
 */
function revealInTabStrip(tab: HTMLElement): void {
  const strip = tab.closest<HTMLElement>('[role="tablist"]');
  if (strip === null) return;
  const item = tab.getBoundingClientRect();
  const view = strip.getBoundingClientRect();
  strip.scrollLeft += Math.min(0, item.left - view.left) + Math.max(0, item.right - view.right);
  strip.scrollTop += Math.min(0, item.top - view.top) + Math.max(0, item.bottom - view.bottom);
}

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
            'relative flex h-11 w-14 min-h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg p-0.5 shadow-none dark:data-[state=active]:bg-sidebar-accent',
            isSelected
              ? 'bg-sidebar-accent text-foreground'
              : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground',
          )}
        >
          <span className="shrink-0" aria-hidden="true">
            {entry.renderIcon(14)}
          </span>
          {badge > 0 ? (
            <Badge
              variant="warning"
              size="count"
              className="pointer-events-none absolute top-0.5 right-0.5 h-3.5 min-w-3.5 px-0.5 text-ui-xs"
            >
              {badge}
            </Badge>
          ) : null}
          <span className="max-w-full truncate type-dense-table">{panelShortTitle(entry)}</span>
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
        <Separator className="w-6 bg-sidebar-border" />
      ) : null}
      {secondaryPanels.map(renderButton)}
    </>
  );
}

function InspectorCompactTab({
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
  const selected = entry.id === activeTab;
  return (
    <TabsTrigger
      ref={selected ? activeTabRef : undefined}
      value={entry.id}
      disabled={entry.sessionOnly && session === undefined}
      data-ui="inspector-tab"
      data-panel-id={entry.id}
      aria-label={badge > 0 ? `${entry.title} (${badge} waiting)` : entry.title}
      className={cn(
        'relative flex h-9 min-h-9 shrink-0 items-center gap-1 rounded-lg px-2 whitespace-nowrap shadow-none touch-or-compact:h-11 touch-or-compact:min-h-11',
        selected
          ? 'bg-sidebar-accent text-foreground'
          : 'text-muted-foreground hover:bg-sidebar-accent/55 hover:text-foreground',
      )}
    >
      <span className="shrink-0" aria-hidden="true">
        {entry.renderIcon(14)}
      </span>
      <span>{panelShortTitle(entry)}</span>
      {badge > 0 ? (
        <Badge variant="warning" size="count" className="h-4 min-w-4 px-1 text-ui-xs">
          {badge}
        </Badge>
      ) : null}
    </TabsTrigger>
  );
}

function InspectorHeaderTitle({
  plugin,
  activeBadge,
}: {
  readonly plugin: PanelEntry | undefined;
  readonly activeBadge: number;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 px-1">
      <span className="truncate type-label font-semibold text-foreground">
        {plugin?.title ?? 'Inspector'}
      </span>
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
          className="size-7 text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      )}
    </>
  );
}

function InspectorPanelView({
  client,
  session,
  workspace,
  messages,
  pending,
  waiting,
  open,
  tab,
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
  readonly tab: InspectorTab;
  readonly compact: boolean;
  readonly plugin: PanelEntry | undefined;
  readonly onOpenPolicy: (() => void) | undefined;
  readonly onClose: (() => void) | undefined;
}) {
  return (
    <DisplayTarget
      compact={compact}
      input={{
        id: `inspector:${tab}`,
        domain: 'inspector.section',
        kind: tab,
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
  );
}

const InspectorPanelContent = defineSurface('inspector.panel', InspectorPanelView);

/**
 * Right inspector panel: uses a docked vertical icon rail + clean title header
 * on desktop and a persistent labeled horizontal tab strip on compact sheets.
 */
export function DetailPanel({
  session,
  workspace,
  messages: explicitMessages,
  pending,
  open = true,
  tab = 'overview',
  maximized = false,
  overlay = false,
  registry: explicitRegistry,
  onSelectTab,
  onToggleMaximize,
  onClose,
  onOpenPolicy,
}: DetailPanelProps) {
  const liveMessages = useThreadMessages(session?.id, open && explicitMessages === undefined);
  const messages = explicitMessages ?? liveMessages;
  const narrow = useCompactViewport();
  // A sheet is at most a tablet column wide, so it takes the tab strip instead of the rail.
  const compact = overlay || narrow;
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
    if (activeTabRef.current !== null) revealInTabStrip(activeTabRef.current);
  }, [activeTab]);

  useEffect(
    () =>
      subscribePanelSignals(registry.plugins, (panelId) => {
        onSelectTab?.((panelId === 'tools' ? 'overview' : panelId) as InspectorTab);
      }),
    [onSelectTab, registry],
  );

  const waiting = session === undefined ? [] : pending.filter((request) => request.sessionId === session.id);
  const corePanels = CORE_PANEL_IDS.flatMap((id) => {
    const entry = registry.plugins.find((candidate) => candidate.id === id);
    return entry === undefined ? [] : [entry];
  });
  const secondaryPanels = registry.plugins.filter(
    (entry) => !CORE_PANEL_IDS.includes(entry.id as (typeof CORE_PANEL_IDS)[number]),
  );
  const activeBadge =
    plugin === undefined ? 0 : panelBadgeCount(plugin, waiting.length, coordinationPendingCount);

  return (
    <InspectorPanelTemplate
      activeTab={activeTab}
      onSelectTab={(next) => onSelectTab?.(next as InspectorTab)}
      // The sheet's tab strip already names the panel, so it shares one row with the close button.
      headerTitle={compact ? undefined : <InspectorHeaderTitle plugin={plugin} activeBadge={activeBadge} />}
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
      tabs={
        compact
          ? [...corePanels, ...secondaryPanels].map((entry) => (
              <InspectorCompactTab
                key={entry.id}
                entry={entry}
                activeTab={activeTab}
                session={session}
                badge={panelBadgeCount(entry, waiting.length, coordinationPendingCount)}
                activeTabRef={activeTabRef}
              />
            ))
          : undefined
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
        tab={activeTab}
        compact={compact}
        plugin={plugin}
        onOpenPolicy={onOpenPolicy}
        onClose={onClose}
      />
    </InspectorPanelTemplate>
  );
}
