import type { Session } from '@dirijen/web-sdk';
import { dispatchKeybindingEvent, registerCommand, registerKeybinding } from '@dirijen/web-sdk/client';
import { useEffect, useRef, useState } from 'react';
import { focusPane, type PaneLayoutState, pruneStalePanes } from '../thread/panes.ts';

/** Keep the browser tab title informative, including attention counts. */
export function useShellTitle(session: Session | undefined, title: string, waitingCount: number): void {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (waitingCount > 0) {
      document.title = `(${waitingCount}) ${title} · Dirijen`;
    } else if (session !== undefined) {
      document.title = `${title} · Dirijen`;
    } else {
      document.title = 'Dirijen';
    }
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
    const sameSession = prev.sessionId === session?.id;
    let nextMessage = '';
    if (prev.connected !== connected) {
      nextMessage = connected ? 'Live connection restored.' : 'Live connection lost, reconnecting.';
    } else if (sameSession && prev.waitingCount === 0 && waitingCount > 0) {
      nextMessage =
        waitingCount === 1
          ? 'Action needed: 1 request waiting for your answer.'
          : `Action needed: ${waitingCount} requests waiting for your answer.`;
    } else if (sameSession && session !== undefined && prev.state !== session.state) {
      if ((prev.state === 'working' || prev.state === 'starting') && session.state === 'idle') {
        nextMessage = `Reply finished in ${title}.`;
      } else if (session.state === 'errored') {
        nextMessage = `Conversation ${title} ended with an error.`;
      }
    }
    prevStateRef.current = {
      sessionId: session?.id,
      state: session?.state,
      waitingCount,
      connected,
    };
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
  onToggleSidebar,
  onOpenSettings,
}: {
  currentPaneState: PaneLayoutState;
  commitPaneState: (next: PaneLayoutState) => void;
  onOpenSearch: () => void;
  onToggleSidebar: () => void;
  onOpenSettings?: () => void;
}): void {
  const latestRef = useRef({
    currentPaneState,
    commitPaneState,
    onOpenSearch,
    onToggleSidebar,
    onOpenSettings,
  });
  latestRef.current = { currentPaneState, commitPaneState, onOpenSearch, onToggleSidebar, onOpenSettings };

  useEffect(() => {
    const disposers: Array<() => void> = [
      registerCommand(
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
      registerCommand(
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
      registerCommand(
        {
          id: 'pane.focusSlot',
          title: 'Focus pane slot',
          category: 'Panes',
          handler: (ctx) => {
            const idx = typeof ctx.args === 'number' ? ctx.args : -1;
            const { currentPaneState: paneState, commitPaneState: commit } = latestRef.current;
            if (idx >= 0) {
              const targetId = paneState.slots?.[idx] ?? paneState.paneIds[idx];
              if (targetId !== undefined && targetId !== null) commit(focusPane(paneState, targetId));
            }
          },
        },
        { pluginId: 'host', layer: 'builtin', order: 30 },
      ),
      registerKeybinding(
        {
          id: 'builtin:sidebar.focusSearch',
          commandId: 'sidebar.focusSearch',
          key: 'mod+k',
          allowInInput: true,
        },
        { pluginId: 'host', layer: 'builtin' },
      ),
      registerKeybinding(
        { id: 'builtin:sidebar.toggle', commandId: 'sidebar.toggle', key: 'mod+b', allowInInput: true },
        { pluginId: 'host', layer: 'builtin' },
      ),
      registerCommand(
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
      registerKeybinding(
        { id: 'builtin:settings.open', commandId: 'settings.open', key: 'mod+,', allowInInput: true },
        { pluginId: 'host', layer: 'builtin' },
      ),
      ...[0, 1, 2, 3].map((slotIdx) =>
        registerKeybinding(
          {
            id: `builtin:pane.focusSlot:${slotIdx + 1}`,
            commandId: 'pane.focusSlot',
            key: `alt+${slotIdx + 1}`,
            args: slotIdx,
            allowInInput: true,
            when: () =>
              slotIdx <
              Math.max(
                latestRef.current.currentPaneState.slots?.length ?? 0,
                latestRef.current.currentPaneState.paneIds.length,
              ),
          },
          { pluginId: 'host', layer: 'builtin' },
        ),
      ),
    ];

    const onKeyDown = (event: KeyboardEvent): void => {
      if (dispatchKeybindingEvent(event)) {
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      for (const dispose of disposers.reverse()) dispose();
    };
  }, []);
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
    if (loading || error !== null) return;
    if (currentPaneState.paneIds.length === 0 && currentPaneState.activeId === null) return;
    const validIds = new Set(allSessions.map((candidate) => candidate.id));
    const pruned = pruneStalePanes(currentPaneState, validIds);
    if (
      pruned.activeId !== currentPaneState.activeId ||
      pruned.paneIds.length !== currentPaneState.paneIds.length ||
      pruned.paneIds.some((id, i) => id !== currentPaneState.paneIds[i])
    ) {
      commitPaneState(pruned);
    }
  }, [allSessions, commitPaneState, currentPaneState, error, loading]);
}
