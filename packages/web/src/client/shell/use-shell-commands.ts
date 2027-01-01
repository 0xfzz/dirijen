/**
 * Shell command and inspector capability registrations for the app shell.
 */

import type { Session } from '@dirijen/web-sdk';
import { InspectorCapabilityToken } from '@dirijen/web-sdk/client';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { useEffect } from 'react';
import type { InspectorTab } from '../panels/detail-panel.tsx';
import { activeTheme, setThemePreference } from '../theme/index.ts';
import { CHAT_DETAILS_CHORD, THEME_TOGGLE_CHORD } from './shell-chords.ts';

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
  readonly onNewChat: () => void;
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
    onNewChat,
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
          id: 'chat.new',
          title: 'New chat',
          category: 'Chats',
          handler: () => {
            onNewChat();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 26 },
      ),
      runtime.commands.register(
        {
          id: 'details.toggle',
          title: 'Toggle inspector',
          category: 'Inspector',
          handler: async () => {
            const open = inspectorStateRef.current.open;
            await runtime.commands.execute(open ? 'inspector.close' : 'inspector.openPanel');
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 44 },
      ),
      runtime.commands.registerKeybinding(
        { id: 'builtin:details.toggle', commandId: 'details.toggle', key: CHAT_DETAILS_CHORD },
        { pluginId: 'host', layer: 'builtin' },
      ),
      runtime.commands.register(
        {
          id: 'theme.toggle',
          title: 'Switch light / dark theme',
          category: 'Preferences',
          handler: () => {
            setThemePreference(activeTheme() === 'dark' ? 'light' : 'dark');
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 27 },
      ),
      runtime.commands.registerKeybinding(
        { id: 'builtin:theme.toggle', commandId: 'theme.toggle', key: THEME_TOGGLE_CHORD },
        { pluginId: 'host', layer: 'builtin' },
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
    onNewChat,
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
