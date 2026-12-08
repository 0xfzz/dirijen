import type { PaneTemplateId, PaneTemplateSpec } from '../../contracts/api.ts';
import type { PluginLayer } from '../../plugins/manifest.ts';
import { createExtensionPoint } from '../../shared/extension-registry.ts';

export interface PaneTemplateRegistration extends PaneTemplateSpec {
  readonly pluginId?: string;
  readonly order?: number;
  readonly priority?: number;
  readonly layer?: PluginLayer;
}

export const paneTemplateExtensionPoint = createExtensionPoint<PaneTemplateRegistration>({
  id: 'pane.template',
  capability: ['ui:slots', 'ui:override', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
});

export function subscribePaneTemplates(listener: () => void): () => void {
  return paneTemplateExtensionPoint.subscribe(listener);
}

export function getPaneTemplatesSnapshot(): number {
  return paneTemplateExtensionPoint.getSnapshot();
}

/** Register a custom pane layout template; returns an unsubscribe callback for cleanup. */
export function registerPaneTemplate(registration: PaneTemplateRegistration): () => void {
  return paneTemplateExtensionPoint.contribute({
    id: registration.id,
    pluginId: registration.pluginId ?? registration.id,
    ...(registration.layer !== undefined ? { layer: registration.layer } : {}),
    priority: registration.priority ?? 0,
    order: registration.order ?? 0,
    spec: registration,
  });
}

export function getRegisteredPaneTemplates(): readonly PaneTemplateRegistration[] {
  return paneTemplateExtensionPoint.resolved().map((entry) => entry.spec);
}

export function findRegisteredPaneTemplate(id: PaneTemplateId): PaneTemplateRegistration | undefined {
  return paneTemplateExtensionPoint.find(id)?.spec;
}
