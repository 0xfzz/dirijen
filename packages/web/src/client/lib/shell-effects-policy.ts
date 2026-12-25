/**
 * Pure shell title, live-announcement, and stale-pane-prune policy.
 *
 * Extracted from `hooks/use-shell-effects.ts` so transitions and wording can be
 * modeled without DOM timers or React state.
 */
import { APP_NAME, type Session } from '@dirijen/web-sdk';
import { type PaneLayoutState, pruneStalePanes } from '../thread/panes.ts';

export interface AnnouncementSnapshot {
  readonly sessionId: string | undefined;
  readonly state: Session['state'] | undefined;
  readonly waitingCount: number;
  readonly connected: boolean;
}

export function shellDocumentTitle(sessionPresent: boolean, title: string, waitingCount: number): string {
  if (waitingCount > 0) return `(${waitingCount}) ${title} · ${APP_NAME}`;
  if (sessionPresent) return `${title} · ${APP_NAME}`;
  return APP_NAME;
}

/** High-signal assistant/connection transition message, or '' when nothing should be announced. */
export function nextShellAnnouncement(
  prev: AnnouncementSnapshot,
  next: AnnouncementSnapshot,
  title: string,
): string {
  const sameSession = prev.sessionId === next.sessionId;
  if (prev.connected !== next.connected) {
    return next.connected ? 'Live connection restored.' : 'Live connection lost, reconnecting.';
  }
  if (sameSession && prev.waitingCount === 0 && next.waitingCount > 0) {
    return next.waitingCount === 1
      ? 'Action needed: 1 request waiting for your answer.'
      : `Action needed: ${next.waitingCount} requests waiting for your answer.`;
  }
  if (sameSession && next.state !== undefined && prev.state !== next.state) {
    if ((prev.state === 'working' || prev.state === 'starting') && next.state === 'idle') {
      return `Reply finished in ${title}.`;
    }
    if (next.state === 'errored') {
      return `Conversation ${title} ended with an error.`;
    }
  }
  return '';
}

/** Skip pruning while loading, on error, or for the empty layout. */
export function shouldSkipPanePrune(
  loading: boolean,
  error: string | null,
  layout: PaneLayoutState,
): boolean {
  return loading || error !== null || (layout.paneIds.length === 0 && layout.activeId === null);
}

/** Prune stale pane members and report whether the state actually changed. */
export function prunePaneLayout(
  layout: PaneLayoutState,
  validIds: ReadonlySet<string>,
): { readonly next: PaneLayoutState; readonly changed: boolean } {
  const next = pruneStalePanes(layout, validIds);
  const changed =
    next.activeId !== layout.activeId ||
    next.paneIds.length !== layout.paneIds.length ||
    next.paneIds.some((id, i) => id !== layout.paneIds[i]);
  return { next: changed ? next : layout, changed };
}
