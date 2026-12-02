import { FolderOpen, GitDiff, SlidersHorizontal, Terminal, Wrench } from '@phosphor-icons/react';
import { EmptyState } from '@/components/empty-state.tsx';
import { ScrollArea } from '@/components/ui/scroll-area.tsx';
import { FilesPanel } from '@/files/files-panel.tsx';
import { GitPanel } from '@/git/git-panel.tsx';
import { SessionControls } from '../controls/session-controls.tsx';
import { LogsPanel } from '../logs-panel.tsx';
import { getRightPanelMeta, RIGHT_PANELS, type RightPanelId } from '../panel-pins.ts';
import { OverviewPanel } from './overview-panel.tsx';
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

// Sanity guard: keep panel plugin registration aligned with RIGHT_PANELS policy order.
void RIGHT_PANELS;
