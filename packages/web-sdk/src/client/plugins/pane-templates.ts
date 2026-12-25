import type { PaneTemplateId } from '../../contracts/api.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import { contributePaneTemplate, type PaneTemplateRegistration } from './pane-templates-core.ts';

export * from './pane-templates-core.ts';

export const paneTemplateExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.paneTemplate,
);

export function subscribePaneTemplates(listener: () => void): () => void {
  return paneTemplateExtensionPoint.subscribe(listener);
}

export function getPaneTemplatesSnapshot(): number {
  return paneTemplateExtensionPoint.getSnapshot();
}

export function registerPaneTemplate(registration: PaneTemplateRegistration): () => void {
  return contributePaneTemplate(paneTemplateExtensionPoint, registration);
}

export function getRegisteredPaneTemplates(): readonly PaneTemplateRegistration[] {
  return paneTemplateExtensionPoint.resolved().map((entry) => entry.spec);
}

export function findRegisteredPaneTemplate(id: PaneTemplateId): PaneTemplateRegistration | undefined {
  return paneTemplateExtensionPoint.find(id)?.spec;
}
