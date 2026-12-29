import {
  createExtensionPoint,
  createExtensionPointRegistry,
  type ExtensionCapabilityRequirement,
  type ExtensionContributionInput,
  type ExtensionPoint,
  type ExtensionPointCollisionPolicy,
  type ExtensionPointDescriptor,
  type ExtensionPointErrorReporter,
  type ExtensionPointRegistry,
  type ExtensionPointRegistryOptions,
  getExtensionPoint,
  listExtensionPoints,
  type RegisteredContribution,
} from '../../shared/extension-registry.ts';
import { actionContributionExtensionPoint } from './actions.ts';
import { changeExtractorExtensionPoint } from './change-extractors.ts';
import {
  commandExtensionPoint,
  commandInterceptorExtensionPoint,
  keybindingExtensionPoint,
} from './command-bus.ts';
import { composerInterceptorExtensionPoint } from './composer-intercept.ts';
import { codeFenceExtensionPoint } from './fence/code-fence.ts';
import { inspectorPanelExtensionPoint } from './inspector-panels.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import { paneTemplateExtensionPoint } from './pane-templates.ts';
import { sessionFilterExtensionPoint, sessionSortExtensionPoint } from './session-ext.ts';
import { themeExtensionPoint } from './theme-registry.ts';
import { threadEventFolderExtensionPoint } from './thread-events.ts';
import { toolRendererExtensionPoint } from './tool-renderers.ts';

export * from './extension-points-core.ts';
export {
  createExtensionPoint,
  createExtensionPointRegistry,
  type ExtensionCapabilityRequirement,
  type ExtensionContributionInput,
  type ExtensionPoint,
  type ExtensionPointCollisionPolicy,
  type ExtensionPointDescriptor,
  type ExtensionPointErrorReporter,
  type ExtensionPointRegistry,
  type ExtensionPointRegistryOptions,
  getExtensionPoint,
  listExtensionPoints,
  type RegisteredContribution,
};

export const overlayPageExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.overlayPage,
);

export const sidebarViewExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.sidebarView,
);

export const filePreviewerExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.filePreviewer,
);

export const promptReferenceExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.promptReference,
);

export const completionProviderExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.completionProvider,
);

export const settingsSectionExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.settingsSection,
);

export const crewWorldExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.crewWorld,
);

export const crewBadgeExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.crewBadge,
);

export const avatarPackExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.avatarPack,
);

export const coordinationEventFormatterExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.coordinationEventFormatter,
);

export const recipeEditorExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.recipeEditor,
);

export const recipeRunViewExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.recipeRunView,
);

/**
 * Legacy module-level point map; each entry delegates to the installed default
 * runtime. Getter-backed so module evaluation order across the runtime cycle
 * never reads a point binding before its domain module initializes.
 */
export const ExtensionPoints = {
  get inspectorPanel() {
    return inspectorPanelExtensionPoint;
  },
  get paneTemplate() {
    return paneTemplateExtensionPoint;
  },
  get sessionFilter() {
    return sessionFilterExtensionPoint;
  },
  get sessionSort() {
    return sessionSortExtensionPoint;
  },
  get composerInterceptor() {
    return composerInterceptorExtensionPoint;
  },
  get threadEventFolder() {
    return threadEventFolderExtensionPoint;
  },
  get theme() {
    return themeExtensionPoint;
  },
  get overlayPage() {
    return overlayPageExtensionPoint;
  },
  get settingsSection() {
    return settingsSectionExtensionPoint;
  },
  get sidebarView() {
    return sidebarViewExtensionPoint;
  },
  get filePreviewer() {
    return filePreviewerExtensionPoint;
  },
  get completionProvider() {
    return completionProviderExtensionPoint;
  },
  get promptReference() {
    return promptReferenceExtensionPoint;
  },
  get command() {
    return commandExtensionPoint;
  },
  get commandInterceptor() {
    return commandInterceptorExtensionPoint;
  },
  get keybinding() {
    return keybindingExtensionPoint;
  },
  get action() {
    return actionContributionExtensionPoint;
  },
  get changeExtractor() {
    return changeExtractorExtensionPoint;
  },
  get toolRenderer() {
    return toolRendererExtensionPoint;
  },
  get crewWorld() {
    return crewWorldExtensionPoint;
  },
  get crewBadge() {
    return crewBadgeExtensionPoint;
  },
  get avatarPack() {
    return avatarPackExtensionPoint;
  },
  get coordinationEventFormatter() {
    return coordinationEventFormatterExtensionPoint;
  },
  get recipeEditor() {
    return recipeEditorExtensionPoint;
  },
  get recipeRunView() {
    return recipeRunViewExtensionPoint;
  },
  get codeFence() {
    return codeFenceExtensionPoint;
  },
} as const;
