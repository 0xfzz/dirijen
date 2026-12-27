import type { PluginCapability, PluginLayer } from '../../plugins/manifest.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { ClientRuntime } from './runtime.ts';
import { createTrackedDisposers, type PluginClientSource } from './sdk-build.ts';
import { createSdkGate } from './sdk-capability-matrix.ts';
import {
  createActionsApi,
  createCommandsApi,
  createKeybindingsApi,
  createScopesApi,
} from './sdk-commands.ts';
import { createComposerApi, createThreadApi } from './sdk-composer.ts';
import {
  createExtensionsApi,
  createPagesApi,
  createPanesApi,
  createSessionsApi,
  createTranscriptApi,
} from './sdk-contributions.ts';
import { buildWireSlices, createApiPort, createEventsPort, createRecipesPort } from './sdk-ports.ts';
import { createStorageApi } from './sdk-storage.ts';
import type { ClientPluginSdk, CreateClientPluginSdkOptions } from './sdk-types.ts';
import { createDisplayApi, createThemeApi, createUiApi } from './sdk-ui.ts';

export {
  getClientPluginCapabilities,
  type PluginCapabilityStore,
  setClientPluginCapabilities,
} from './capabilities.ts';
export { SDK_FEATURE_CAPABILITIES, type SdkFeature } from './sdk-capability-matrix.ts';
export type * from './sdk-types.ts';

function normalizePluginLayer(layer?: string): PluginLayer {
  switch (layer) {
    case 'kernel':
    case 'builtin':
    case 'harness':
    case 'override':
      return layer;
    default:
      return 'user';
  }
}

/**
 * Build the client plugin SDK by composing per-namespace factories. All
 * capability gating flows through the declarative `SDK_FEATURE_CAPABILITIES`
 * matrix via `gate.requireFeature`; denied contributions return the shared
 * withheld no-op and are recorded for diagnostics.
 */
export function createClientPluginSdk(options: CreateClientPluginSdkOptions): ClientPluginSdk {
  const runtime: ClientRuntime = options.runtime ?? getDefaultClientRuntime();
  const displayAdapter = options.displayAdapter ?? runtime.display.adapter;
  const pluginId = options.pluginId ?? 'plugin';
  const layer = normalizePluginLayer(options.layer);
  const grantedCapabilities: ReadonlySet<PluginCapability> | undefined =
    options.capabilities !== undefined
      ? new Set(options.capabilities)
      : runtime.capabilities.get(options.pluginId);
  const gate = createSdkGate({
    pluginId,
    grantedCapabilities,
    onCapabilityDenied: options.onCapabilityDenied,
  });
  const { track, disposeAll } = createTrackedDisposers();
  const resolvedClient = options.client ?? runtime.transport.client;
  const eventsHub = options.events ?? runtime.transport.events;

  let sdk!: ClientPluginSdk;
  const getSdk = (): ClientPluginSdk => sdk;
  const ctx = {
    runtime,
    displayAdapter,
    pluginId,
    layer,
    gate,
    track,
    getSdk,
    resolvedClient: resolvedClient as PluginClientSource | undefined,
    eventsHub,
  };

  const display = createDisplayApi(ctx);
  const ui = createUiApi(ctx);
  const theme = createThemeApi(ctx);
  const scopes = createScopesApi(ctx);
  const commands = createCommandsApi(ctx);
  const keybindings = createKeybindingsApi(ctx);
  const actions = createActionsApi(ctx);
  const composer = createComposerApi(ctx);
  const thread = createThreadApi(ctx);
  const sessions = createSessionsApi(ctx);
  const transcript = createTranscriptApi(ctx);
  const panes = createPanesApi(ctx);
  const pages = createPagesApi(ctx);
  const extensions = createExtensionsApi(ctx);
  const { settings, storage } = createStorageApi(ctx);
  const events = createEventsPort(eventsHub, track);
  const api = resolvedClient !== undefined ? createApiPort(resolvedClient, track) : undefined;
  const clientSlices = buildWireSlices(resolvedClient);
  const recipes = createRecipesPort(resolvedClient);

  sdk = {
    ...(options.pluginId !== undefined ? { pluginId: options.pluginId } : {}),
    store: runtime.hostStore,
    settings,
    storage,
    diagnostics: { denials: () => gate.denials() },
    display,
    ui,
    ...(events !== undefined ? { events } : {}),
    ...(api !== undefined ? { api } : {}),
    ...(clientSlices !== undefined ? { client: clientSlices } : {}),
    ...(recipes !== undefined ? { recipes } : {}),
    scopes,
    commands,
    keybindings,
    actions,
    composer,
    thread,
    sessions,
    transcript,
    theme,
    panes,
    pages,
    extensions,
    disposeAll,
  };
  return sdk;
}
