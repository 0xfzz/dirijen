/**
 * Shell command and inspector capability registrations for the app shell.
 */

import type { Session } from '@dirijen/web-sdk';
import { InspectorCapabilityToken } from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { useEffect } from 'react';
import { toggleCrewStripVisible } from '../coordination/lifecycle/preferences.ts';
import type { InspectorTab } from '../panels/detail-panel.tsx';

export interface ShellCommandDeps {
  readonly session: Session | undefined;
  readonly inspectorStateRef: { current: { open: boolean; tab: InspectorTab } };
  readonly openDetailDrawer: (tab: InspectorTab) => void;
  readonly setDetailOpen: (open: boolean) => void;
  readonly setDetailMaximized: (maximized: boolean) => void;
  readonly hasOpenPlugins: boolean;
  readonly hasOpenGallery: boolean;
  readonly openPluginsSettings: () => void;
  readonly onOpenGallery?: (() => void) | undefined;
}

export function useShellCommands(deps: ShellCommandDeps): void {
  const runtime = useClientRuntime();
  const {
    session,
    inspectorStateRef,
    openDetailDrawer,
    setDetailOpen,
    setDetailMaximized,
    hasOpenPlugins,
    hasOpenGallery,
    openPluginsSettings,
    onOpenGallery,
  } = deps;
  useEffect(() => {
    const inspectorRef = runtime.scopes.provide(
      InspectorCapabilityToken,
      { surface: 'inspector', sessionId: session?.id, workspaceId: session?.workspaceId },
      {
        openPanel: (panelId) => {
          inspectorStateRef.current = { open: true, tab: panelId as InspectorTab };
          openDetailDrawer(panelId as InspectorTab);
        },
        close: () => {
          inspectorStateRef.current = { ...inspectorStateRef.current, open: false };
          setDetailOpen(false);
          setDetailMaximized(false);
        },
        activePanel: () => (inspectorStateRef.current.open ? inspectorStateRef.current.tab : null),
        isOpen: () => inspectorStateRef.current.open,
      },
    );
    const disposers = [
      inspectorRef,
      runtime.commands.register(
        {
          id: 'inspector.openPanel',
          title: 'Open inspector panel',
          category: 'Inspector',
          handler: (ctx) => {
            const tab =
              typeof ctx.args === 'string' && ctx.args !== ''
                ? (ctx.args as InspectorTab)
                : inspectorStateRef.current.tab;
            inspectorStateRef.current = { open: true, tab };
            openDetailDrawer(tab);
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 40 },
      ),
      runtime.commands.register(
        {
          id: 'crew.toggleStrip',
          title: 'Toggle agent strip',
          category: 'Agents',
          handler: () => {
            toggleCrewStripVisible();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 42 },
      ),
      runtime.commands.register(
        {
          id: 'inspector.close',
          title: 'Close inspector panel',
          category: 'Inspector',
          handler: () => {
            inspectorStateRef.current = { ...inspectorStateRef.current, open: false };
            setDetailOpen(false);
            setDetailMaximized(false);
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 41 },
      ),
      ...(hasOpenPlugins
        ? [
            runtime.commands.register(
              {
                id: 'nav.openPlugins',
                title: 'Open plugins manager',
                category: 'Navigation',
                handler: () => openPluginsSettings(),
              },
              { pluginId: 'host', layer: 'builtin', order: 50 },
            ),
          ]
        : []),
      ...(hasOpenGallery
        ? [
            runtime.commands.register(
              {
                id: 'nav.openGallery',
                title: 'Open UI components gallery',
                category: 'Navigation',
                handler: () => onOpenGallery?.(),
              },
              { pluginId: 'host', layer: 'builtin', order: 51 },
            ),
          ]
        : []),
    ];
    return () => {
      for (const dispose of disposers.reverse()) dispose();
    };
  }, [
    hasOpenGallery,
    hasOpenPlugins,
    openDetailDrawer,
    session?.id,
    session?.workspaceId,
    setDetailOpen,
    setDetailMaximized,
    onOpenGallery,
    openPluginsSettings,
    runtime,
    inspectorStateRef,
  ]);
}
