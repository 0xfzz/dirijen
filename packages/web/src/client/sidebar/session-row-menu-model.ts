/**
 * Pure menu-model derivation for a sidebar session row. Compact and desktop
 * menus share these move/pane target lists and labels; only the presentation
 * (flattened labeled sections vs submenus) differs.
 */
import { MAX_WORKSPACE_PANE_SESSIONS, type Pane, type Workspace } from '@dirijen/web-sdk';

export interface SessionRowMoveTarget {
  readonly id: string;
  readonly name: string;
}

export interface SessionRowPaneTarget {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly capacity: number;
  readonly disabled: boolean;
}

export interface SessionRowMenuModelInput {
  readonly compact: boolean;
  readonly sessionId: string;
  readonly otherWorkspaces: readonly Workspace[];
  readonly panes: readonly Pane[];
  readonly canGroupToPane: boolean;
  readonly canCreatePane: boolean;
  readonly canAssignToPane: boolean;
}

export interface SessionRowMenuModel {
  readonly flatten: boolean;
  readonly moveLabel: string;
  readonly groupLabel: string;
  readonly showMove: boolean;
  readonly showGroup: boolean;
  readonly showNewPane: boolean;
  readonly moveTargets: readonly SessionRowMoveTarget[];
  readonly paneTargets: readonly SessionRowPaneTarget[];
}

export const SESSION_ROW_MENU_LABELS = {
  move: 'Move to…',
  group: 'Add to pane…',
  newPane: 'New pane…',
} as const;

export function buildSessionRowMenuModel(input: SessionRowMenuModelInput): SessionRowMenuModel {
  const moveTargets = input.otherWorkspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.name,
  }));
  const paneTargets = input.canAssignToPane
    ? input.panes.map((pane) => ({
        id: pane.id,
        name: pane.name,
        count: pane.sessionIds.length,
        capacity: MAX_WORKSPACE_PANE_SESSIONS,
        disabled:
          pane.sessionIds.includes(input.sessionId) || pane.sessionIds.length >= MAX_WORKSPACE_PANE_SESSIONS,
      }))
    : [];
  return {
    flatten: input.compact,
    moveLabel: SESSION_ROW_MENU_LABELS.move,
    groupLabel: SESSION_ROW_MENU_LABELS.group,
    showMove: input.otherWorkspaces.length > 0,
    showGroup: input.canGroupToPane,
    showNewPane: input.canCreatePane,
    moveTargets,
    paneTargets,
  };
}
