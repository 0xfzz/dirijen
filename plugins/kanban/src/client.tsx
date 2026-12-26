import { type ClientPluginSdk, registerLauncherSurface } from '@dirijen/web-sdk/client';
import { Kanban } from '@phosphor-icons/react';
import { KanbanView, openKanbanPage } from './kanban-view.tsx';
import { COMMAND_OPEN_ID, PAGE_PATH, PANEL_ID, PLUGIN_ID } from './shared.ts';

export function activate(sdk: ClientPluginSdk): () => void {
  return registerLauncherSurface(sdk, {
    page: {
      id: PLUGIN_ID,
      path: PAGE_PATH,
      title: 'Kanban Board',
      render: ({ onBack }) => <KanbanView variant="page" onBack={onBack} />,
    },
    panel: {
      id: PANEL_ID,
      title: 'Kanban',
      description: 'Project-based global Kanban boards shared between you and agents across sessions.',
      wide: true,
      order: 85,
      renderIcon: (size) => <Kanban size={size} aria-hidden="true" />,
      renderBody: () => <KanbanView variant="panel" onOpenFullPage={openKanbanPage} />,
    },
    command: {
      id: COMMAND_OPEN_ID,
      title: 'Open Kanban board',
      category: 'Tasks',
      handler: () => {
        openKanbanPage();
      },
    },
    keybinding: {
      commandId: COMMAND_OPEN_ID,
      key: 'mod+shift+k',
      allowInInput: false,
    },
    action: {
      id: `${PLUGIN_ID}:open-page`,
      location: 'sidebar.footer.menu',
      commandId: COMMAND_OPEN_ID,
      label: 'Kanban board',
      icon: <Kanban size={16} aria-hidden="true" />,
      group: 'plugin',
      order: 85,
    },
  });
}

export default { activate };
