import type { ReactNode } from 'react';
import type { AttentionRequest, Message, Session, Workspace } from '../../contracts/api.ts';
import type { PluginLayer } from '../../plugins/manifest.ts';
import { createExtensionPoint } from '../../shared/extension-registry.ts';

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
  readonly priority?: number;
  readonly layer?: PluginLayer;
  readonly pluginId?: string;
  /** Ambient SDK handle automatically injected when rendering the panel body. */
  readonly sdk?: unknown;
  readonly badgeCount?: (ctx: {
    readonly waitingCount: number;
    readonly coordinationPendingCount?: number | undefined;
  }) => number;
  readonly renderIcon: (size: number) => ReactNode;
  readonly renderBody: (ctx: InspectorPanelRenderContextLike) => ReactNode;
}

export const inspectorPanelExtensionPoint = createExtensionPoint<InspectorPanelRegistration>({
  id: 'inspector.panel',
  capability: ['ui:slots', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
});

export function subscribeInspectorPanels(listener: () => void): () => void {
  return inspectorPanelExtensionPoint.subscribe(listener);
}

export function getInspectorPanelsSnapshot(): number {
  return inspectorPanelExtensionPoint.getSnapshot();
}

/** Register a custom right-sidebar inspector panel; returns a disposer for cleanup. */
export function registerInspectorPanel(registration: InspectorPanelRegistration): () => void {
  return inspectorPanelExtensionPoint.contribute({
    id: registration.id,
    pluginId: registration.pluginId ?? registration.id,
    ...(registration.layer !== undefined ? { layer: registration.layer } : {}),
    priority: registration.priority ?? 0,
    order: registration.order ?? 100,
    ...(registration.sdk !== undefined ? { sdk: registration.sdk } : {}),
    spec: registration,
  });
}

export function getRegisteredInspectorPanels(): readonly InspectorPanelRegistration[] {
  return inspectorPanelExtensionPoint.resolved().map((entry) => entry.spec);
}
