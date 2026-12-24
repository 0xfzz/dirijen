/**
 * Pure shell-session helper: recents and pane-slot focus targets.
 *
 * Extracted from `shell/use-shell-session-actions.ts` (recent folder list) and
 * `shell/use-shell-commands.ts` (pane slot focus target/availability).
 */
import type { Session } from '@dirijen/web-sdk';
import type { PaneLayoutState } from '../thread/panes.ts';

/** Unique non-empty working folders: server cwd first, then sessions' cwds. */
export function recentSessionFolders(serverCwd: string, sessions: readonly Pick<Session, 'cwd'>[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [serverCwd, ...sessions.map((s) => s.cwd)]) {
    if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out;
}

/** Focus target for a 0-based pane slot: explicit slot member, else pane member. */
export function paneSlotTarget(paneState: PaneLayoutState, slotIndex: number): string | null {
  const target = paneState.slots?.[slotIndex] ?? paneState.paneIds[slotIndex];
  return target === undefined || target === null ? null : target;
}

/** Number of invalidated slots after a session is removed from a pane's slot list. */
export function clearPaneSlotMembers(
  slots: readonly (string | null)[] | undefined,
  sessionId: string,
): (string | null)[] | undefined {
  return slots?.map((id) => (id === sessionId ? null : id));
}

/** Slot keybinding applies while the index is within the max of slots/pane members. */
export function paneSlotAvailable(paneState: PaneLayoutState, slotIndex: number): boolean {
  return slotIndex < Math.max(paneState.slots?.length ?? 0, paneState.paneIds.length);
}
