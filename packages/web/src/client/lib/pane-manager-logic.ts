/**
 * Pure pane-manager membership/update planning for `hooks/use-pane-manager.ts`.
 *
 * Extracted so slot insertion, template upgrade, reusable-pane discovery, and
 * matching-saved-pane detection can be modeled without React/API effects.
 */
import {
  MAX_WORKSPACE_PANE_SESSIONS,
  type Pane,
  type PaneTemplateId,
  type WorkspacePaneSettings,
} from '@dirijen/web-sdk';
import { defaultTemplateForCount, getPaneTemplateSlotCount, MAX_OPEN_PANES } from '../thread/panes.ts';

export interface AssignSessionPlan {
  readonly update: {
    readonly sessionIds: string[];
    readonly settings: WorkspacePaneSettings;
  };
}

/** Plan adding a session to a pane, rejecting duplicates/full panes without mutation. */
export function planAssignSessionToPane(
  targetPane: Pane,
  sessionId: string,
):
  | { readonly ok: true; readonly update: AssignSessionPlan['update'] }
  | { readonly ok: false; readonly reason: 'duplicate' | 'full' } {
  if (targetPane.sessionIds.includes(sessionId)) return { ok: false, reason: 'duplicate' };
  if (targetPane.sessionIds.length >= MAX_WORKSPACE_PANE_SESSIONS) return { ok: false, reason: 'full' };
  const nextSessionIds = [...targetPane.sessionIds, sessionId];
  const baseSlots = [...(targetPane.settings?.slots ?? targetPane.sessionIds)];
  const emptyIdx = baseSlots.indexOf(null);
  if (emptyIdx !== -1) baseSlots[emptyIdx] = sessionId;
  else if (baseSlots.length < MAX_WORKSPACE_PANE_SESSIONS) baseSlots.push(sessionId);
  const currentTemplate = targetPane.settings?.template;
  const currentCap =
    currentTemplate !== undefined && currentTemplate !== 'single'
      ? getPaneTemplateSlotCount(currentTemplate, baseSlots.length)
      : 0;
  const nextTemplate: PaneTemplateId | undefined =
    currentCap < baseSlots.length ? defaultTemplateForCount(baseSlots.length) : currentTemplate;
  return {
    ok: true,
    update: {
      sessionIds: nextSessionIds,
      settings: {
        ...targetPane.settings,
        ...(nextTemplate !== undefined ? { template: nextTemplate } : {}),
        slots: baseSlots,
      },
    },
  };
}

/** Pick a saved pane already holding the opened session and its companion, if any. */
export function findReusablePaneForOpen(
  panes: readonly Pane[],
  sessionId: string,
  companionId: string | null,
): Pane | undefined {
  return panes.find((candidate) => {
    if (!candidate.sessionIds.includes(sessionId)) return false;
    return companionId === null || candidate.sessionIds.includes(companionId);
  });
}

/** A pane already holding the same set of open sessions as the current view. */
export function findMatchingSavedPane(
  panes: readonly Pane[],
  workspacePaneId: string | null | undefined,
  openSessionIds: readonly string[],
  validSessionIds: ReadonlySet<string>,
): Pane | undefined {
  const explicit = workspacePaneId ? panes.find((pane) => pane.id === workspacePaneId) : undefined;
  if (explicit !== undefined) return explicit;
  if (openSessionIds.length <= 1) return undefined;
  const openSet = new Set(openSessionIds);
  return panes.find((pane) => {
    const valid = pane.sessionIds.filter((sid) => validSessionIds.has(sid));
    return valid.length === openSet.size && valid.every((sid) => openSet.has(sid));
  });
}

export { MAX_OPEN_PANES };
