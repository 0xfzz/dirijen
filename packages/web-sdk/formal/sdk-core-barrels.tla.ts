/**
 * DIRECT — exercises the public barrel modules and their re-export wiring:
 * `packages/web-sdk/src/index.ts`, `src/contracts/index.ts`,
 * `src/plugins/index.ts`, `src/display/index.ts`, `src/client/index.ts`,
 * `src/client/runtime/index.ts`, `src/client/api/index.ts`,
 * `src/client/plugins/index.ts`, `src/server/index.ts`, and
 * `src/server/settings.ts`.
 *
 * Each barrel is a pure forwarding surface; the model compares representative
 * exported symbols against the direct implementation modules (identity for
 * functions/objects, presence for constants/namespaces) so a dropped or
 * misrouted re-export fails.
 *
 * State: `lastGroup` selects one barrel group at a time; `groupHolds` records
 * whether every identity/presence check in that group passed.
 * Bounds: fixed symbol identity checks.
 * Properties: `barrelExportsHold` — every barrel forwards the same function
 * object (or present constant) as its source module for every checked area.
 * Exclusions: `src/client/hooks/index.ts` (imports React hooks, modeled in
 * `sdk-core-hooks.tla.ts`), type-only exports (erased at runtime; covered by
 * compile-time imports in the contract models), package.json export-map paths.
 */
import * as protocol from '@dirijen/protocol';
import * as v from 'valibot';
import * as adapterManifestDirect from '../src/adapters/manifest.ts';
import * as apiBarrel from '../src/client/api/index.ts';
import * as clientBarrel from '../src/client/index.ts';
import * as actionsDirect from '../src/client/plugins/actions.ts';
import * as changeExtractorsDirect from '../src/client/plugins/change-extractors.ts';
import * as commandBusDirect from '../src/client/plugins/command-bus.ts';
import * as composerAttachmentsDirect from '../src/client/plugins/composer-attachments.ts';
import * as composerInterceptDirect from '../src/client/plugins/composer-intercept.ts';
import * as contextDirect from '../src/client/plugins/context.ts';
import * as extensionPointsDirect from '../src/client/plugins/extension-points.ts';
import * as hostStoreDirect from '../src/client/plugins/host-store.ts';
import * as clientPluginsBarrel from '../src/client/plugins/index.ts';
import * as inspectorPanelsDirect from '../src/client/plugins/inspector-panels.ts';
import * as launcherDirect from '../src/client/plugins/launcher.ts';
import * as paneTemplatesDirect from '../src/client/plugins/pane-templates.ts';
import * as runtimeDirect from '../src/client/plugins/runtime.ts';
import * as scopeTreeDirect from '../src/client/plugins/scope-tree.ts';
import * as sessionExtDirect from '../src/client/plugins/session-ext.ts';
import * as pluginStorageDirect from '../src/client/plugins/storage.ts';
import * as themeRegistryDirect from '../src/client/plugins/theme-registry.ts';
import * as threadEventsDirect from '../src/client/plugins/thread-events.ts';
import * as clientConfigDirect from '../src/client/runtime/client-config.ts';
import * as errorsDirect from '../src/client/runtime/errors.ts';
import * as httpTransportDirect from '../src/client/runtime/http-transport.ts';
import * as runtimeBarrel from '../src/client/runtime/index.ts';
import * as responsiveDirect from '../src/client/runtime/responsive.ts';
import * as shellLayoutDirect from '../src/client/runtime/shell-layout.ts';
import * as storageDirect from '../src/client/runtime/storage.ts';
import * as storageKeysDirect from '../src/client/runtime/storage-keys.ts';
import * as wireDecodeDirect from '../src/client/runtime/wire-decode.ts';
import * as wireErrorDirect from '../src/client/runtime/wire-error.ts';
import * as apiContractDirect from '../src/contracts/api.ts';
import * as attachmentsDirect from '../src/contracts/attachments.ts';
import * as coordinationDirect from '../src/contracts/coordination.ts';
import * as fileKindDirect from '../src/contracts/file-kind.ts';
import * as gitTypesDirect from '../src/contracts/git-types.ts';
import * as contractsBarrel from '../src/contracts/index.ts';
import * as promptBlockDirect from '../src/contracts/prompt-block.ts';
import * as promptReferenceDirect from '../src/contracts/prompt-reference.ts';
import * as promptKindsDirect from '../src/contracts/prompt-reference-kinds.ts';
import * as displayBarrel from '../src/display/index.ts';
import * as displayRegistryDirect from '../src/display/registry.ts';
import * as root from '../src/index.ts';
import * as pluginsBarrel from '../src/plugins/index.ts';
import * as coreLifecycleDirect from '../src/plugins/lifecycle.ts';
import * as manifestDirect from '../src/plugins/manifest.ts';
import * as resolverDirect from '../src/plugins/resolver.ts';
import * as trustDirect from '../src/plugins/trust.ts';
import * as serverContextDirect from '../src/server/context.ts';
import * as hooksDirect from '../src/server/hooks.ts';
import * as serverHttpDirect from '../src/server/http.ts';
import * as serverBarrel from '../src/server/index.ts';
import * as serverPluginAppDirect from '../src/server/plugin-app.ts';
import * as serverSettings from '../src/server/settings.ts';
import * as serverSseDirect from '../src/server/sse.ts';
import * as extensionRegistryDirect from '../src/shared/extension-registry.ts';
import * as pluginSettingsDirect from '../src/shared/plugin-settings.ts';
import * as primitivesDirect from '../src/shared/primitives.ts';

type GroupId =
  | 'root'
  | 'contracts'
  | 'plugins'
  | 'display'
  | 'client'
  | 'runtime'
  | 'api'
  | 'client_plugins'
  | 'server'
  | 'settings';

let lastGroup: GroupId | 'none' = 'none';
let groupHolds = true;

const evaluate = (id: GroupId): boolean => {
  if (id === 'root') {
    return (
      root.errorMessage === protocol.errorMessage &&
      root.toError === protocol.toError &&
      root.validateAdapterManifest === adapterManifestDirect.validateAdapterManifest &&
      root.ADAPTER_SOURCE_RANK === adapterManifestDirect.ADAPTER_SOURCE_RANK &&
      root.normalizeWorkspaceAttachmentPath === attachmentsDirect.normalizeWorkspaceAttachmentPath &&
      root.grantedCapabilities === trustDirect.grantedCapabilities &&
      root.isTrustedSource === trustDirect.isTrustedSource &&
      root.hasGrantedCapability === manifestDirect.hasGrantedCapability &&
      root.PLUGIN_LIFECYCLE_STATES === manifestDirect.PLUGIN_LIFECYCLE_STATES &&
      root.PLUGIN_LAYERS === manifestDirect.PLUGIN_LAYERS &&
      root.PLUGIN_LAYER_RANK === manifestDirect.PLUGIN_LAYER_RANK &&
      root.LAYER_RANK === manifestDirect.PLUGIN_LAYER_RANK &&
      root.pluginLayerRank === extensionRegistryDirect.pluginLayerRank &&
      root.clamp === primitivesDirect.clamp &&
      root.isRecord === primitivesDirect.isRecord &&
      root.createExtensionPoint === extensionRegistryDirect.createExtensionPoint
    );
  }
  if (id === 'contracts') {
    return (
      contractsBarrel.normalizeWorkspaceAttachmentPath ===
        attachmentsDirect.normalizeWorkspaceAttachmentPath &&
      contractsBarrel.channelAddress === coordinationDirect.channelAddress &&
      contractsBarrel.classifyFile === fileKindDirect.classifyFile &&
      contractsBarrel.isRepoPath === gitTypesDirect.isRepoPath &&
      contractsBarrel.buildPromptReference === promptReferenceDirect.buildPromptReference &&
      contractsBarrel.BUILTIN_PROMPT_REFERENCE_KINDS ===
        promptReferenceDirect.BUILTIN_PROMPT_REFERENCE_KINDS &&
      contractsBarrel.parsePromptReferenceWire === promptKindsDirect.parsePromptReferenceWire &&
      contractsBarrel.createDirijenBlockPrompt === promptBlockDirect.createDirijenBlockPrompt &&
      contractsBarrel.PANE_GRID_TEMPLATES === apiContractDirect.PANE_GRID_TEMPLATES &&
      contractsBarrel.MAX_SEARCH_RESULTS === fileKindDirect.MAX_SEARCH_RESULTS
    );
  }
  if (id === 'plugins') {
    return (
      pluginsBarrel.validatePluginManifest === manifestDirect.validatePluginManifest &&
      pluginsBarrel.PLUGIN_CAPABILITIES === manifestDirect.PLUGIN_CAPABILITIES &&
      pluginsBarrel.PLUGIN_LAYERS === manifestDirect.PLUGIN_LAYERS &&
      pluginsBarrel.PLUGIN_LAYER_RANK === manifestDirect.PLUGIN_LAYER_RANK &&
      pluginsBarrel.grantedCapabilities === trustDirect.grantedCapabilities &&
      pluginsBarrel.isTrustedSource === trustDirect.isTrustedSource
    );
  }
  if (id === 'display') {
    return (
      displayBarrel.orderTranslators === displayRegistryDirect.orderTranslators &&
      displayBarrel.createDisplayAdapter === displayRegistryDirect.createDisplayAdapter
    );
  }
  if (id === 'client') {
    return (
      clientBarrel.createClient === apiBarrel.createClient &&
      clientBarrel.createHttpTransport === httpTransportDirect.createHttpTransport &&
      clientBarrel.WireError === wireErrorDirect.WireError &&
      clientBarrel.query === httpTransportDirect.query &&
      clientBarrel.executeCommand === commandBusDirect.executeCommand &&
      clientBarrel.createClientPluginSdk === contextDirect.createClientPluginSdk &&
      clientBarrel.createClientRuntime === runtimeDirect.createClientRuntime &&
      clientBarrel.createMemoryStorage === storageDirect.createMemoryStorage
    );
  }
  if (id === 'runtime') {
    return (
      runtimeBarrel.createHttpTransport === httpTransportDirect.createHttpTransport &&
      runtimeBarrel.WireError === wireErrorDirect.WireError &&
      runtimeBarrel.schemaDecoder === wireDecodeDirect.schemaDecoder &&
      runtimeBarrel.describeError === errorsDirect.describeError &&
      runtimeBarrel.isCompactViewport === responsiveDirect.isCompactViewport &&
      runtimeBarrel.COMPACT_VIEWPORT_WIDTH === clientConfigDirect.COMPACT_VIEWPORT_WIDTH &&
      runtimeBarrel.TOAST_AUTO_DISMISS_MS === clientConfigDirect.TOAST_AUTO_DISMISS_MS &&
      runtimeBarrel.CLIENT_STORAGE_PREFIX === storageKeysDirect.CLIENT_STORAGE_PREFIX &&
      runtimeBarrel.SHELL_LAYOUT_STORAGE_KEY === storageKeysDirect.SHELL_LAYOUT_STORAGE_KEY &&
      runtimeBarrel.loadShellLayout === shellLayoutDirect.loadShellLayout &&
      runtimeBarrel.createMemoryStorage === storageDirect.createMemoryStorage &&
      runtimeBarrel.messagesDecoder !== undefined &&
      runtimeBarrel.bootstrapDecoder !== undefined
    );
  }
  if (id === 'api') {
    return (
      apiBarrel.createAdapterApi !== undefined &&
      apiBarrel.createAttachmentsApi !== undefined &&
      apiBarrel.createAttentionApi !== undefined &&
      apiBarrel.createAuthApi !== undefined &&
      apiBarrel.createCoordinationApi !== undefined &&
      apiBarrel.createEventsApi !== undefined &&
      apiBarrel.createFilesApi !== undefined &&
      apiBarrel.createGitApi !== undefined &&
      apiBarrel.createLogsApi !== undefined &&
      apiBarrel.createPaneApi !== undefined &&
      apiBarrel.createPluginsApi !== undefined &&
      apiBarrel.createPolicyApi !== undefined &&
      apiBarrel.createSessionApi !== undefined &&
      apiBarrel.createSystemApi !== undefined &&
      apiBarrel.createWorkspaceApi !== undefined &&
      apiBarrel.createHttpTransport === httpTransportDirect.createHttpTransport &&
      apiBarrel.WireError === wireErrorDirect.WireError
    );
  }
  if (id === 'client_plugins') {
    return (
      clientPluginsBarrel.registerActionContribution === actionsDirect.registerActionContribution &&
      clientPluginsBarrel.registerChangeExtractor === changeExtractorsDirect.registerChangeExtractor &&
      clientPluginsBarrel.registerCommand === commandBusDirect.registerCommand &&
      clientPluginsBarrel.attachComposerArtifact === composerAttachmentsDirect.attachComposerArtifact &&
      clientPluginsBarrel.registerComposerInterceptor ===
        composerInterceptDirect.registerComposerInterceptor &&
      clientPluginsBarrel.createClientPluginSdk === contextDirect.createClientPluginSdk &&
      clientPluginsBarrel.createClientRuntime === runtimeDirect.createClientRuntime &&
      clientPluginsBarrel.overlayPageExtensionPoint === extensionPointsDirect.overlayPageExtensionPoint &&
      clientPluginsBarrel.getHostStore === hostStoreDirect.getHostStore &&
      clientPluginsBarrel.registerInspectorPanel === inspectorPanelsDirect.registerInspectorPanel &&
      clientPluginsBarrel.registerLauncherSurface === launcherDirect.registerLauncherSurface &&
      clientPluginsBarrel.registerPaneTemplate === paneTemplatesDirect.registerPaneTemplate &&
      clientPluginsBarrel.provideScopedCapability === scopeTreeDirect.provideScopedCapability &&
      clientPluginsBarrel.registerSessionFilter === sessionExtDirect.registerSessionFilter &&
      clientPluginsBarrel.createPluginStorageAccess === pluginStorageDirect.createPluginStorageAccess &&
      clientPluginsBarrel.registerTheme === themeRegistryDirect.registerTheme &&
      clientPluginsBarrel.registerThreadEventFolder === threadEventsDirect.registerThreadEventFolder
    );
  }
  if (id === 'server') {
    return (
      typeof serverBarrel.v.safeParse === 'function' &&
      serverBarrel.v.safeParse === v.safeParse &&
      serverBarrel.canTransition === coreLifecycleDirect.canTransition &&
      serverBarrel.PluginLifecycleManager === coreLifecycleDirect.PluginLifecycleManager &&
      serverBarrel.assertPluginCapability === coreLifecycleDirect.assertPluginCapability &&
      serverBarrel.resolvePluginOrder === resolverDirect.resolvePluginOrder &&
      serverBarrel.createServerHookPipeline === hooksDirect.createServerHookPipeline &&
      serverBarrel.executeHookedOperation === hooksDirect.executeHookedOperation &&
      serverBarrel.definePluginServerContext === serverContextDirect.definePluginServerContext &&
      serverBarrel.createPluginApp === serverPluginAppDirect.createPluginApp &&
      serverBarrel.guardPluginRoute === serverPluginAppDirect.guardPluginRoute &&
      serverBarrel.mountPluginRoutes === serverPluginAppDirect.mountPluginRoutes &&
      serverBarrel.statusForErrorCode === serverHttpDirect.statusForErrorCode &&
      serverBarrel.parseJsonBody === serverHttpDirect.parseJsonBody &&
      serverBarrel.parseQuery === serverHttpDirect.parseQuery &&
      serverBarrel.parseOptionalIntQuery === serverHttpDirect.parseOptionalIntQuery &&
      serverBarrel.readBoundedRequestBytes === serverHttpDirect.readBoundedRequestBytes &&
      serverBarrel.HttpError === serverHttpDirect.HttpError &&
      serverBarrel.DEFAULT_MAX_JSON_BYTES === serverHttpDirect.DEFAULT_MAX_JSON_BYTES &&
      serverBarrel.createSseResponse === serverSseDirect.createSseResponse &&
      serverBarrel.validatePluginSettings === pluginSettingsDirect.validatePluginSettings &&
      serverBarrel.registerPromptReferenceKind === promptKindsDirect.registerPromptReferenceKind
    );
  }
  return serverSettings.validatePluginSettings === pluginSettingsDirect.validatePluginSettings;
};

export const checkBarrelGroup = (id: GroupId) => {
  if (lastGroup !== 'none') return;
  lastGroup = id;
  groupHolds = evaluate(id);
};

export const barrelExportsHold = () => lastGroup === 'none' || groupHolds;
