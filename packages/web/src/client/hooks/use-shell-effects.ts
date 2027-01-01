import type { Session } from '@dirijen/web-sdk';
import { useClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import { useEffect, useRef, useState } from 'react';
import { browserPageDom } from '../lib/page-dom.ts';
import {
  nextShellAnnouncement,
  prunePaneLayout,
  shellDocumentTitle,
  shouldSkipPanePrune,
} from '../lib/shell-effects-policy.ts';
import { paneSlotAvailable, paneSlotTarget } from '../lib/shell-session-helpers.ts';
import { focusPane, type PaneLayoutState } from '../thread/panes.ts';

/** Keep the browser tab title informative, including attention counts. */
export function useShellTitle(session: Session | undefined, title: string, waitingCount: number): void {
  useEffect(() => {
    browserPageDom.setDocumentTitle(shellDocumentTitle(session !== undefined, title, waitingCount));
  }, [session, title, waitingCount]);
}

/** Announce high-signal assistant and connection transitions for screen readers. */
export function useShellAnnouncements(
  session: Session | undefined,
  title: string,
  waitingCount: number,
  connected: boolean,
): string {
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const prevStateRef = useRef<{
    sessionId: string | undefined;
    state: Session['state'] | undefined;
    waitingCount: number;
    connected: boolean;
  }>({
    sessionId: session?.id,
    state: session?.state,
    waitingCount,
    connected,
  });

  useEffect(() => {
    const prev = prevStateRef.current;
    const next = {
      sessionId: session?.id,
      state: session?.state,
      waitingCount,
      connected,
    };
    const nextMessage = nextShellAnnouncement(prev, next, title);
    prevStateRef.current = next;
    if (nextMessage !== '') setLiveAnnouncement(nextMessage);
  }, [connected, session, title, waitingCount]);

  return liveAnnouncement;
}

/**
 * Register core shell commands/keybindings (`Cmd/Ctrl+K`, `Cmd/Ctrl+B`,
 * `Alt+1..4`) and dispatch global keyboard shortcuts through the generalized
 * `CommandBus` + `KeybindingRegistry`.
 */
export function useShellShortcuts({
  currentPaneState,
  commitPaneState,
  onOpenSearch,
  onOpenPalette,
  onToggleSidebar,
  onOpenSettings,
}: {
  currentPaneState: PaneLayoutState;
  commitPaneState: (next: PaneLayoutState) => void;
  onOpenSearch: () => void;
  onOpenPalette?: () => void;
  onToggleSidebar: () => void;
  onOpenSettings?: () => void;
}): void {
  const runtime = useClientRuntime();
  const latestRef = useRef({
    currentPaneState,
    commitPaneState,
    onOpenSearch,
    onOpenPalette,
    onToggleSidebar,
    onOpenSettings,
  });
  latestRef.current = {
    currentPaneState,
    commitPaneState,
    onOpenSearch,
    onOpenPalette,
    onToggleSidebar,
    onOpenSettings,
  };

  useEffect(() => {
    const disposers: Array<() => void> = [
      runtime.commands.register(
        {
          id: 'sidebar.focusSearch',
          title: 'Search chats',
          category: 'Navigation',
          handler: () => {
            latestRef.current.onOpenSearch();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 10 },
      ),
      runtime.commands.register(
        {
          id: 'sidebar.toggle',
          title: 'Toggle sidebar',
          category: 'Navigation',
          handler: () => {
            latestRef.current.onToggleSidebar();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 20 },
      ),
      runtime.commands.register(
        {
          id: 'pane.focusSlot',
          title: 'Focus pane slot',
          category: 'Panes',
          handler: (ctx) => {
            const idx = typeof ctx.args === 'number' ? ctx.args : -1;
            const { currentPaneState: paneState, commitPaneState: commit } = latestRef.current;
            if (idx >= 0) {
              const targetId = paneSlotTarget(paneState, idx);
              if (targetId !== null) commit(focusPane(paneState, targetId));
            }
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 30 },
      ),
      runtime.commands.register(
        {
          id: 'palette.open',
          title: 'Open command palette',
          category: 'Navigation',
          handler: () => {
            if (latestRef.current.onOpenPalette !== undefined) {
              latestRef.current.onOpenPalette();
              return;
            }
            latestRef.current.onOpenSearch();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 5 },
      ),
      runtime.commands.registerKeybinding(
        {
          id: 'builtin:palette.open',
          commandId: 'palette.open',
          key: 'mod+k',
          allowInInput: true,
        },
        { pluginId: 'host', layer: 'builtin' },
      ),
      runtime.commands.registerKeybinding(
        {
          id: 'builtin:sidebar.focusSearch',
          commandId: 'sidebar.focusSearch',
          key: 'mod+shift+f',
          allowInInput: true,
        },
        { pluginId: 'host', layer: 'builtin' },
      ),
      runtime.commands.registerKeybinding(
        { id: 'builtin:sidebar.toggle', commandId: 'sidebar.toggle', key: 'mod+b', allowInInput: true },
        { pluginId: 'host', layer: 'builtin' },
      ),
      runtime.commands.register(
        {
          id: 'settings.open',
          title: 'Open settings',
          category: 'Preferences',
          handler: () => {
            latestRef.current.onOpenSettings?.();
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 25 },
      ),
      runtime.commands.registerKeybinding(
        { id: 'builtin:settings.open', commandId: 'settings.open', key: 'mod+,', allowInInput: true },
        { pluginId: 'host', layer: 'builtin' },
      ),
      ...[0, 1, 2, 3].map((slotIdx) =>
        runtime.commands.registerKeybinding(
          {
            id: `builtin:pane.focusSlot:${slotIdx + 1}`,
            commandId: 'pane.focusSlot',
            key: `alt+${slotIdx + 1}`,
            args: slotIdx,
            allowInInput: true,
            when: () => paneSlotAvailable(latestRef.current.currentPaneState, slotIdx),
          },
          { pluginId: 'host', layer: 'builtin' },
        ),
      ),
    ];

    const onKeyDown = (event: KeyboardEvent): void => {
      if (runtime.commands.dispatchKeybindingEvent(event)) {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      for (const dispose of disposers.reverse()) dispose();
    };
  }, [runtime]);
}

/** Clear stale/deleted session selections once sessions finish loading. */
export function usePruneStalePanes({
  loading,
  error,
  allSessions,
  currentPaneState,
  commitPaneState,
}: {
  loading: boolean;
  error: string | null;
  allSessions: readonly Session[];
  currentPaneState: PaneLayoutState;
  commitPaneState: (next: PaneLayoutState) => void;
}): void {
  useEffect(() => {
    if (shouldSkipPanePrune(loading, error, currentPaneState)) return;
    const validIds = new Set(allSessions.map((candidate) => candidate.id));
    const { next, changed } = prunePaneLayout(currentPaneState, validIds);
    if (changed) commitPaneState(next);
  }, [allSessions, commitPaneState, currentPaneState, error, loading]);
}
