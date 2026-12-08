import {
  getInspectorPanelsSnapshot,
  getRegisteredInspectorPanels,
  subscribeInspectorPanels,
} from '@dirijen/web-sdk/client';
import { EmptyState, ScrollArea } from '@dirijen/web-sdk/ui';
import { FolderOpen, GitDiff, SlidersHorizontal, Terminal, Wrench } from '@phosphor-icons/react';
import { useMemo, useSyncExternalStore } from 'react';
import { FilesPanel } from '@/files/files-panel.tsx';
import { GitPanel } from '@/git/git-panel.tsx';
import { SessionControls } from '../thread/controls/session-controls.tsx';
import { LogsPanel } from './logs-panel.tsx';
import { OverviewPanel } from './overview-panel.tsx';
import { getRightPanelMeta, RIGHT_PANELS, type RightPanelId } from './panel-pins.ts';
import {
  createInspectorPanelRegistry,
  type InspectorPanelPlugin,
  type InspectorPanelRegistry,
  type InspectorPanelRenderContext,
} from './plugin-registry.ts';

export type { InspectorPanelPlugin, InspectorPanelRegistry, InspectorPanelRenderContext };
export { createInspectorPanelRegistry };

export const defaultInspectorPanels: readonly InspectorPanelPlugin[] = [
  {
    ...getRightPanelMeta('files'),
    wide: true,
    renderIcon: (size) => <FolderOpen size={size} aria-hidden="true" />,
    renderBody: ({ session }) => <FilesPanel session={session} />,
  },
  {
    ...getRightPanelMeta('git'),
    wide: true,
    renderIcon: (size) => <GitDiff size={size} aria-hidden="true" />,
    renderBody: ({ session, open }) => <GitPanel session={session} active={open} />,
  },
  {
    ...getRightPanelMeta('overview'),
    badgeCount: ({ waitingCount }) => waitingCount,
    renderIcon: (size) => <SlidersHorizontal size={size} aria-hidden="true" />,
    renderBody: ({ session, workspace, waiting, onOpenPolicy }) => (
      <OverviewPanel session={session} workspace={workspace} waiting={waiting} onOpenPolicy={onOpenPolicy} />
    ),
  },
  {
    ...getRightPanelMeta('tools'),
    renderIcon: (size) => <Wrench size={size} aria-hidden="true" />,
    renderBody: ({ client, session, messages }) =>
      session === undefined ? (
        <div className="flex h-full items-center justify-center overflow-y-auto p-4">
          <EmptyState
            size="compact"
            surface="card"
            icon={<Wrench size={18} aria-hidden="true" />}
            title="No chat selected"
            hint="Select or start a conversation to configure its model, permissions, shell, and tasks."
          />
        </div>
      ) : (
        <ScrollArea className="h-full">
          <div className="p-3">
            {/* Keyed by session: staged values and refusals belong to one conversation. */}
            <SessionControls key={session.id} client={client} session={session} messages={messages} />
          </div>
        </ScrollArea>
      ),
  },
  {
    ...getRightPanelMeta('logs'),
    renderIcon: (size) => <Terminal size={size} aria-hidden="true" />,
    renderBody: ({ open }) => <LogsPanel active={open} />,
  },
];

export const defaultInspectorPanelRegistry: InspectorPanelRegistry<RightPanelId> =
  createInspectorPanelRegistry<RightPanelId>(defaultInspectorPanels, 'overview');

/** Reactive right-panel registry combining built-ins and plugin-contributed panels. */
export function useInspectorPanelRegistry(): InspectorPanelRegistry<RightPanelId> {
  const version = useSyncExternalStore(
    subscribeInspectorPanels,
    getInspectorPanelsSnapshot,
    getInspectorPanelsSnapshot,
  );
  return useMemo(() => {
    void version;
    const contributed = getRegisteredInspectorPanels();
    if (contributed.length === 0) return defaultInspectorPanelRegistry;

    const builtinIds = new Set(defaultInspectorPanels.map((panel) => panel.id));
    const extras: InspectorPanelPlugin<RightPanelId>[] = contributed
      .filter((panel) => !builtinIds.has(panel.id))
      .map((panel) => ({
        id: panel.id,
        title: panel.title,
        description: panel.description,
        sessionOnly: panel.sessionOnly ?? false,
        ariaLabel: panel.ariaLabel ?? panel.title,
        ...(panel.activeAriaLabel !== undefined ? { activeAriaLabel: panel.activeAriaLabel } : {}),
        ...(panel.wide !== undefined ? { wide: panel.wide } : {}),
        ...(panel.badgeCount !== undefined ? { badgeCount: panel.badgeCount } : {}),
        renderIcon: panel.renderIcon,
        renderBody: (ctx) =>
          panel.renderBody({
            session: ctx.session,
            workspace: ctx.workspace,
            messages: ctx.messages,
            pending: ctx.pending,
            waiting: ctx.waiting,
            open: ctx.open,
          }),
      }));

    if (extras.length === 0) return defaultInspectorPanelRegistry;
    return createInspectorPanelRegistry<RightPanelId>([...defaultInspectorPanels, ...extras], 'overview');
  }, [version]);
}

// Sanity guard: keep panel plugin registration aligned with RIGHT_PANELS policy order.
void RIGHT_PANELS;
