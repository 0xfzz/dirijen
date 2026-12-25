import type { PaneTemplateSpec } from '../../contracts/api.ts';
import type { PluginLayer } from '../../plugins/manifest.ts';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';

export interface PaneTemplateRegistration extends PaneTemplateSpec {
  readonly pluginId?: string;
  readonly order?: number;
  readonly priority?: number;
  readonly layer?: PluginLayer;
}

export function createPaneTemplateExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<PaneTemplateRegistration> {
  return registry.create<PaneTemplateRegistration>({
    id: 'pane.template',
    capability: ['ui:slots', 'ui:override', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => a.order - b.order || a.id.localeCompare(b.id),
  });
}

/** Register a custom pane layout template; returns an unsubscribe callback for cleanup. */
export function contributePaneTemplate(
  point: ExtensionPoint<PaneTemplateRegistration>,
  registration: PaneTemplateRegistration,
): () => void {
  return point.contribute({
    id: registration.id,
    pluginId: registration.pluginId ?? registration.id,
    ...(registration.layer !== undefined ? { layer: registration.layer } : {}),
    priority: registration.priority ?? 0,
    order: registration.order ?? 0,
    spec: registration,
  });
}
