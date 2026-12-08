import type { Session } from '@dirijen/web-sdk';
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
 * Global keyboard shortcuts: Cmd/Ctrl+K searches chats, Cmd/Ctrl+B toggles
 * the sidebar, and Alt+1..4 focuses open split panes.
 */
export function useShellShortcuts({
  currentPaneState,
  commitPaneState,
  onOpenSearch,
  onToggleSidebar,
}: {
  currentPaneState: PaneLayoutState;
  commitPaneState: (next: PaneLayoutState) => void;
  onOpenSearch: () => void;
  onToggleSidebar: () => void;
}): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        const idx = Number.parseInt(event.key, 10) - 1;
        if (idx >= 0 && idx < currentPaneState.paneIds.length) {
          const targetId = currentPaneState.paneIds[idx];
          if (targetId !== undefined) {
            event.preventDefault();
            commitPaneState(focusPane(currentPaneState, targetId));
          }
        }
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'k' && !event.shiftKey) {
        event.preventDefault();
        onOpenSearch();
      } else if (key === 'b' && !event.shiftKey) {
        event.preventDefault();
        onToggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [commitPaneState, currentPaneState, onOpenSearch, onToggleSidebar]);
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
