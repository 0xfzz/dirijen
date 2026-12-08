import type { ReactNode } from 'react';
import type { AttentionRequest, Message, Session, Workspace } from '../../contracts/api.ts';

export interface InspectorPanelRenderContextLike {
  readonly session: Session | undefined;
  readonly workspace: Workspace | undefined;
  readonly messages?: readonly Message[] | undefined;
  readonly pending: readonly AttentionRequest[];
  readonly waiting: readonly AttentionRequest[];
  readonly open: boolean;
}

export interface InspectorPanelRegistration {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly sessionOnly?: boolean;
  readonly wide?: boolean;
  readonly ariaLabel?: string;
  readonly activeAriaLabel?: string;
  readonly order?: number;
  readonly pluginId?: string;
  readonly badgeCount?: (ctx: { readonly waitingCount: number }) => number;
  readonly renderIcon: (size: number) => ReactNode;
  readonly renderBody: (ctx: InspectorPanelRenderContextLike) => ReactNode;
}

const panels: InspectorPanelRegistration[] = [];
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function emitChange(): void {
  snapshotVersion += 1;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeInspectorPanels(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getInspectorPanelsSnapshot(): number {
  return snapshotVersion;
}

/** Register a custom right-sidebar inspector panel; returns a disposer for cleanup. */
export function registerInspectorPanel(registration: InspectorPanelRegistration): () => void {
  const idx = panels.findIndex((entry) => entry.id === registration.id);
  if (idx >= 0) {
    panels.splice(idx, 1, registration);
  } else {
    panels.push(registration);
  }
  emitChange();
  return () => {
    const current = panels.indexOf(registration);
    if (current >= 0) {
      panels.splice(current, 1);
      emitChange();
    }
  };
}

export function getRegisteredInspectorPanels(): readonly InspectorPanelRegistration[] {
  return [...panels].sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id));
}
