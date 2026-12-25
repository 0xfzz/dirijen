import { contributeInspectorPanel, type InspectorPanelRegistration } from './inspector-panels-core.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';

export * from './inspector-panels-core.ts';

export const inspectorPanelExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.inspectorPanel,
);

export function subscribeInspectorPanels(listener: () => void): () => void {
  return inspectorPanelExtensionPoint.subscribe(listener);
}

export function getInspectorPanelsSnapshot(): number {
  return inspectorPanelExtensionPoint.getSnapshot();
}

export function registerInspectorPanel(registration: InspectorPanelRegistration): () => void {
  return contributeInspectorPanel(inspectorPanelExtensionPoint, registration);
}

export function getRegisteredInspectorPanels(): readonly InspectorPanelRegistration[] {
  return inspectorPanelExtensionPoint.resolved().map((entry) => entry.spec);
}
