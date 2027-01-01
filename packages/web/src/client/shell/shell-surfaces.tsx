/** The four regions of the workspace shell, as plugin surfaces. */

import { defineSurface } from '@dirijen/web-sdk/ui';
import type { ComponentProps } from 'react';
import { DetailPanel } from '../panels/detail-panel.tsx';
import { SessionsSidebar } from '../sidebar/sessions-sidebar.tsx';
import { WorkspaceShellTemplate } from '../templates/index.ts';
import { ThreadPane } from '../thread/thread-pane.tsx';

export const ThreadPaneSurface = defineSurface('thread.pane', ThreadPane);
export const SidebarSurface = defineSurface('shell.sidebar', SessionsSidebar);
export const InspectorSurface = defineSurface('shell.inspector', DetailPanel);

type ShellLayoutProps = ComponentProps<typeof WorkspaceShellTemplate> & {
  /** Whether the sessions sidebar overlays the thread instead of sitting beside it. */
  readonly compact: boolean;
};

export const ShellLayoutSurface = defineSurface(
  'shell.layout',
  ({ compact: _compact, ...layout }: ShellLayoutProps) => <WorkspaceShellTemplate {...layout} />,
);
