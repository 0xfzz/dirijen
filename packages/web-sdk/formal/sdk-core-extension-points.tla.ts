/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/extension-points.ts`
 * (`ExtensionPoints` map identities, descriptor metadata, and the ordering
 * rules of the exported extension points).
 *
 * State: `lastCase` selects one of 4 extension-point scenarios; `caseHolds`
 * records the evaluated result (one-time evaluation from the initial state).
 * Bounds: fixed temp contributions with distinct priorities/orders/layers (no
 * locale-equal ties).
 * Properties: `ExtensionPoints` exposes every canonical extension point object
 * unchanged; descriptors preserve ids/capability requirements/dedupe flags;
 * settings sections order by layer rank then order; file previewers order by
 * priority then order; overlay/sidebar order ascending; prompt reference kind
 * presentation orders by spec order; contributions dispose cleanly and
 * idempotently.
 * Exclusions: `localeCompare` id tie-order when order+priority+seq are equal,
 * React render functions, host registration of built-in contributions.
 */

import { createClientRuntime } from '../src/client/plugins/runtime.ts';

const runtime = createClientRuntime();
const ExtensionPoints = runtime.extensions.points;
const actionContributionExtensionPoint = ExtensionPoints.action;
const changeExtractorExtensionPoint = ExtensionPoints.changeExtractor;
const commandExtensionPoint = ExtensionPoints.command;
const commandInterceptorExtensionPoint = ExtensionPoints.commandInterceptor;
const keybindingExtensionPoint = ExtensionPoints.keybinding;
const composerInterceptorExtensionPoint = ExtensionPoints.composerInterceptor;
const avatarPackExtensionPoint = ExtensionPoints.avatarPack;
const completionProviderExtensionPoint = ExtensionPoints.completionProvider;
const coordinationEventFormatterExtensionPoint = ExtensionPoints.coordinationEventFormatter;
const crewBadgeExtensionPoint = ExtensionPoints.crewBadge;
const crewWorldExtensionPoint = ExtensionPoints.crewWorld;
const filePreviewerExtensionPoint = ExtensionPoints.filePreviewer;
const overlayPageExtensionPoint = ExtensionPoints.overlayPage;
const promptReferenceExtensionPoint = ExtensionPoints.promptReference;
const settingsSectionExtensionPoint = ExtensionPoints.settingsSection;
const sidebarViewExtensionPoint = ExtensionPoints.sidebarView;
const inspectorPanelExtensionPoint = ExtensionPoints.inspectorPanel;
const paneTemplateExtensionPoint = ExtensionPoints.paneTemplate;
const sessionFilterExtensionPoint = ExtensionPoints.sessionFilter;
const sessionSortExtensionPoint = ExtensionPoints.sessionSort;
const themeExtensionPoint = ExtensionPoints.theme;
const threadEventFolderExtensionPoint = ExtensionPoints.threadEventFolder;

type CaseId = 'extension_point_map' | 'settings_section_order' | 'other_point_order' | 'dispose_cleanup';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'extension_point_map') {
    const mapped =
      ExtensionPoints.inspectorPanel === inspectorPanelExtensionPoint &&
      ExtensionPoints.paneTemplate === paneTemplateExtensionPoint &&
      ExtensionPoints.sessionFilter === sessionFilterExtensionPoint &&
      ExtensionPoints.sessionSort === sessionSortExtensionPoint &&
      ExtensionPoints.composerInterceptor === composerInterceptorExtensionPoint &&
      ExtensionPoints.threadEventFolder === threadEventFolderExtensionPoint &&
      ExtensionPoints.theme === themeExtensionPoint &&
      ExtensionPoints.overlayPage === overlayPageExtensionPoint &&
      ExtensionPoints.settingsSection === settingsSectionExtensionPoint &&
      ExtensionPoints.sidebarView === sidebarViewExtensionPoint &&
      ExtensionPoints.filePreviewer === filePreviewerExtensionPoint &&
      ExtensionPoints.completionProvider === completionProviderExtensionPoint &&
      ExtensionPoints.promptReference === promptReferenceExtensionPoint &&
      ExtensionPoints.command === commandExtensionPoint &&
      ExtensionPoints.commandInterceptor === commandInterceptorExtensionPoint &&
      ExtensionPoints.keybinding === keybindingExtensionPoint &&
      ExtensionPoints.action === actionContributionExtensionPoint &&
      ExtensionPoints.changeExtractor === changeExtractorExtensionPoint &&
      ExtensionPoints.crewWorld === crewWorldExtensionPoint &&
      ExtensionPoints.crewBadge === crewBadgeExtensionPoint &&
      ExtensionPoints.avatarPack === avatarPackExtensionPoint &&
      ExtensionPoints.coordinationEventFormatter === coordinationEventFormatterExtensionPoint;
    const shared = [
      inspectorPanelExtensionPoint,
      paneTemplateExtensionPoint,
      sessionFilterExtensionPoint,
      sessionSortExtensionPoint,
      composerInterceptorExtensionPoint,
      threadEventFolderExtensionPoint,
      themeExtensionPoint,
      overlayPageExtensionPoint,
      settingsSectionExtensionPoint,
      sidebarViewExtensionPoint,
      filePreviewerExtensionPoint,
      completionProviderExtensionPoint,
      promptReferenceExtensionPoint,
      commandExtensionPoint,
      commandInterceptorExtensionPoint,
      keybindingExtensionPoint,
      actionContributionExtensionPoint,
      changeExtractorExtensionPoint,
      crewWorldExtensionPoint,
      crewBadgeExtensionPoint,
      avatarPackExtensionPoint,
      coordinationEventFormatterExtensionPoint,
    ];
    const capabilitiesPresent = shared.every(
      (point) =>
        point.descriptor.capability !== undefined &&
        (typeof point.descriptor.capability === 'string' ||
          (Array.isArray(point.descriptor.capability) && point.descriptor.capability.length > 0)),
    );
    return (
      mapped &&
      capabilitiesPresent &&
      overlayPageExtensionPoint.descriptor.id === 'ui.page' &&
      overlayPageExtensionPoint.descriptor.dedupeById === true &&
      sidebarViewExtensionPoint.descriptor.id === 'sidebar.view' &&
      filePreviewerExtensionPoint.descriptor.id === 'file.previewer' &&
      promptReferenceExtensionPoint.descriptor.id === 'composer.promptReference' &&
      completionProviderExtensionPoint.descriptor.id === 'input.completionProvider' &&
      settingsSectionExtensionPoint.descriptor.id === 'settings.section' &&
      crewWorldExtensionPoint.descriptor.id === 'coordination.crewWorld' &&
      crewBadgeExtensionPoint.descriptor.id === 'coordination.crewBadge' &&
      avatarPackExtensionPoint.descriptor.id === 'coordination.avatarPack' &&
      coordinationEventFormatterExtensionPoint.descriptor.id === 'coordination.journal.formatter'
    );
  }
  if (id === 'settings_section_order') {
    const disposeUser = settingsSectionExtensionPoint.contribute({
      id: 't:user',
      pluginId: 'p1',
      layer: 'user',
      priority: 0,
      order: 1,
      spec: { id: 't:user', title: 'User', render: () => null } as never,
    });
    const disposeBuiltin = settingsSectionExtensionPoint.contribute({
      id: 't:builtin',
      pluginId: 'p1',
      layer: 'builtin',
      priority: 0,
      order: 2,
      spec: { id: 't:builtin', title: 'Builtin', render: () => null } as never,
    });
    const disposeKernel = settingsSectionExtensionPoint.contribute({
      id: 't:kernel',
      pluginId: 'p1',
      layer: 'kernel',
      priority: 0,
      order: 1,
      spec: { id: 't:kernel', title: 'Kernel', render: () => null } as never,
    });
    const disposeOverride = settingsSectionExtensionPoint.contribute({
      id: 't:override',
      pluginId: 'p1',
      layer: 'override',
      priority: 0,
      order: 0,
      spec: { id: 't:override', title: 'Override', render: () => null } as never,
    });
    const ids = settingsSectionExtensionPoint
      .resolved()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    disposeUser();
    disposeBuiltin();
    disposeKernel();
    disposeOverride();
    const after = settingsSectionExtensionPoint
      .resolved()
      .filter((entry) => entry.id.startsWith('t:')).length;
    return ids === 't:kernel,t:builtin,t:user,t:override' && after === 0;
  }
  if (id === 'other_point_order') {
    const dPreviewLow = filePreviewerExtensionPoint.contribute({
      id: 't:preview-low',
      pluginId: 'p1',
      priority: 0,
      order: 1,
      spec: { id: 't:preview-low', wantsText: false, supports: () => true, render: () => null } as never,
    });
    const dPreviewHigh = filePreviewerExtensionPoint.contribute({
      id: 't:preview-high',
      pluginId: 'p1',
      priority: 5,
      order: 9,
      spec: { id: 't:preview-high', wantsText: false, supports: () => true, render: () => null } as never,
    });
    const dOverlayLate = overlayPageExtensionPoint.contribute({
      id: 't:page-late',
      pluginId: 'p1',
      layer: 'user',
      priority: 0,
      order: 2,
      spec: { id: 't:page-late', path: 'late', render: () => null } as never,
    });
    const dOverlayEarly = overlayPageExtensionPoint.contribute({
      id: 't:page-early',
      pluginId: 'p1',
      layer: 'user',
      priority: 0,
      order: 1,
      spec: { id: 't:page-early', path: 'early', render: () => null } as never,
    });
    const dPromptSecond = promptReferenceExtensionPoint.contribute({
      id: 't:ref-second',
      pluginId: 'p1',
      layer: 'user',
      priority: 0,
      order: 2,
      spec: { kind: 't-second', label: 'Second', order: 2 } as never,
    });
    const dPromptFirst = promptReferenceExtensionPoint.contribute({
      id: 't:ref-first',
      pluginId: 'p1',
      layer: 'user',
      priority: 0,
      order: 1,
      spec: { kind: 't-first', label: 'First', order: 1 } as never,
    });
    const previewOrder = filePreviewerExtensionPoint
      .resolved()
      .filter((entry) => entry.id.startsWith('t:preview'))
      .map((entry) => entry.id)
      .join(',');
    const overlayOrder = overlayPageExtensionPoint
      .resolved()
      .filter((entry) => entry.id.startsWith('t:page'))
      .map((entry) => entry.id)
      .join(',');
    const promptOrder = promptReferenceExtensionPoint
      .resolved()
      .filter((entry) => entry.id.startsWith('t:ref'))
      .map((entry) => entry.id)
      .join(',');
    dPreviewLow();
    dPreviewHigh();
    dOverlayLate();
    dOverlayEarly();
    dPromptSecond();
    dPromptFirst();
    return (
      previewOrder === 't:preview-high,t:preview-low' &&
      overlayOrder === 't:page-early,t:page-late' &&
      promptOrder === 't:ref-first,t:ref-second' &&
      filePreviewerExtensionPoint.resolved().filter((entry) => entry.id.startsWith('t:')).length === 0
    );
  }
  const disposeA = sidebarViewExtensionPoint.contribute({
    id: 't:side',
    pluginId: 'p1',
    layer: 'user',
    priority: 0,
    order: 0,
    spec: { id: 't:side', label: () => '', render: () => null } as never,
  });
  const disposeB = completionProviderExtensionPoint.contribute({
    id: 't:complete',
    pluginId: 'p1',
    layer: 'user',
    priority: 0,
    order: 0,
    spec: { id: 't:complete', createProvider: () => undefined } as never,
  });
  const beforeA = sidebarViewExtensionPoint.resolved().filter((entry) => entry.id === 't:side').length;
  disposeA();
  disposeA();
  const afterA = sidebarViewExtensionPoint.resolved().filter((entry) => entry.id === 't:side').length;
  disposeB();
  disposeB();
  const afterB = completionProviderExtensionPoint
    .resolved()
    .filter((entry) => entry.id === 't:complete').length;
  return beforeA === 1 && afterA === 0 && afterB === 0;
};

export const checkExtensionPointCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const extensionPointCasesHold = () => lastCase === 'none' || caseHolds;

// Two runtime catalogs own distinct point objects even for identical ids.
const otherRuntime = createClientRuntime();
const isolationSnapshot = {
  distinctOverlay: otherRuntime.extensions.points.overlayPage !== ExtensionPoints.overlayPage,
  distinctCommand: otherRuntime.extensions.points.command !== ExtensionPoints.command,
  sameId: otherRuntime.extensions.points.overlayPage.descriptor.id === 'ui.page',
  pointsMapComplete:
    Object.keys(ExtensionPoints).length === Object.keys(otherRuntime.extensions.points).length,
};
otherRuntime.dispose();

export const extensionPointRuntimeIsolationHolds = () =>
  isolationSnapshot.distinctOverlay &&
  isolationSnapshot.distinctCommand &&
  isolationSnapshot.sameId &&
  isolationSnapshot.pointsMapComplete;
