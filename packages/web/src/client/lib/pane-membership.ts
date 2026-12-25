/**
 * Pure pane-membership helpers shared by the client store fold and pane manager.
 *
 * The cap comes from the SDK contract (`MAX_WORKSPACE_PANE_SESSIONS`) so the
 * server and every client surface enforce the same pane limit.
 */
import { MAX_WORKSPACE_PANE_SESSIONS, type Pane, type WorkspacePaneSettings } from '@dirijen/web-sdk';

export const MAX_OPEN_PANES = MAX_WORKSPACE_PANE_SESSIONS;

/** Remove one session id from a pane's members, slots, and maximized focus. */
export function removeSessionFromPane(pane: Pane, sessionId: string): Pane {
  if (!pane.sessionIds.includes(sessionId) && !pane.settings?.slots?.includes(sessionId)) return pane;
  const next: Pane = {
    ...pane,
    sessionIds: pane.sessionIds.filter((id) => id !== sessionId),
  };
  if (pane.settings !== undefined) {
    const { maximizedSessionId, ...restSettings } = pane.settings;
    const settings: WorkspacePaneSettings = {
      ...restSettings,
      ...(pane.settings.slots
        ? { slots: pane.settings.slots.map((id) => (id === sessionId ? null : id)) }
        : {}),
      ...(maximizedSessionId !== undefined && maximizedSessionId !== sessionId ? { maximizedSessionId } : {}),
    };
    next.settings = settings;
  }
  return next;
}

/** Remove any session ids that no longer exist from a pane's members, slots, and focus. */
export function removeSessionsFromPane(pane: Pane, removedIds: ReadonlySet<string>): Pane {
  const touchesMembers = pane.sessionIds.some((id) => removedIds.has(id));
  const touchesSlots = pane.settings?.slots?.some((id) => id !== null && removedIds.has(id)) ?? false;
  const touchesMax =
    pane.settings?.maximizedSessionId !== undefined && removedIds.has(pane.settings.maximizedSessionId);
  if (!touchesMembers && !touchesSlots && !touchesMax) return pane;
  const next: Pane = {
    ...pane,
    sessionIds: pane.sessionIds.filter((id) => !removedIds.has(id)),
  };
  if (pane.settings !== undefined) {
    const { maximizedSessionId, ...restSettings } = pane.settings;
    next.settings = {
      ...restSettings,
      ...(pane.settings.slots
        ? { slots: pane.settings.slots.map((id) => (id !== null && removedIds.has(id) ? null : id)) }
        : {}),
      ...(maximizedSessionId !== undefined && !removedIds.has(maximizedSessionId)
        ? { maximizedSessionId }
        : {}),
    };
  }
  return next;
}
