import type { PaneTemplateId, Session } from '@dirijen/web-sdk';
import { createContext, useContext } from 'react';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';

export interface PaneActions {
  readonly onFocusPane: (sessionId: string) => void;
  readonly onClosePane: (sessionId: string) => void;
  readonly onOpenInPane: (sessionId: string) => void;
  readonly onCollapsePanes: () => void;
  readonly onCreateNamedPane?: (() => void) | undefined;
  readonly onEditPaneSetup?: (() => void) | undefined;
  readonly onAssignSlotSession?: ((slotIndex: number, sessionId: string) => void) | undefined;
  readonly onClearSlot?: ((slotIndex: number) => void) | undefined;
  readonly onChangeTemplate?: ((template: PaneTemplateId) => void) | undefined;
  readonly onChangeSizes?: ((sizes: Record<string, number>) => void) | undefined;
  readonly onResetSizes?: (() => void) | undefined;
  readonly onToggleMaximizePane?: ((sessionId: string) => void) | undefined;
  readonly onToggleSessions?: (() => void) | undefined;
  readonly onSelectSession?: ((sessionId: string) => void) | undefined;
  readonly onTogglePanel?: ((panel: RightPanelId) => void) | undefined;
  readonly onDeleteSession?: ((session: Session) => void) | undefined;
}

export interface PaneScopeValue extends PaneActions {
  readonly status: EventHubStatus;
  readonly compact: boolean;
  readonly sessionsOpen: boolean;
  readonly activePanel: RightPanelId | null;
}

const PaneActionsContext = createContext<PaneScopeValue | null>(null);

export const PaneActionsProvider = PaneActionsContext.Provider;

export function usePaneActions(): PaneScopeValue {
  const ctx = useContext(PaneActionsContext);
  if (ctx === null) {
    throw new Error('usePaneActions must be used inside <ThreadPane>');
  }
  return ctx;
}
