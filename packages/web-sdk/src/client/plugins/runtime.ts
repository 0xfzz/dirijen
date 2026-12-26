/**
 * Headless client runtime container (`createClientRuntime`).
 *
 * One instance owns every piece of mutable client state: host snapshot, scopes,
 * capability grants, plugin settings/KV access, extension-point catalog, UI
 * overrides/slots, display enhancers, theme CSS layers, UI error handlers,
 * composer queues/listeners, motion seen keys, injected storage, and optional
 * transport wiring. No factory touches another runtime or module-global state.
 */

import type { StreamItem, UploadedAttachment } from '../../contracts/api.ts';
import type { DisplayAdapter } from '../../display/registry.ts';
import type { DisplayNodeRenderersInitial } from '../../display/types.ts';
import {
  createExtensionPointRegistry,
  type ExtensionPoint,
  type ExtensionPointDescriptor,
  type ExtensionPointRegistry,
} from '../../shared/extension-registry.ts';
import {
  createDisplayRuntime,
  type DisplayRenderEnhancers,
  type DisplayRuntime,
} from '../../ui/runtime/display-runtime.ts';
import { createMotionRuntime, type MotionRuntime } from '../../ui/runtime/motion-runtime.ts';
import {
  createPluginUiErrorRuntime,
  type DisablePluginHandler,
  type PluginUiErrorHandler,
  type PluginUiErrorRuntime,
} from '../../ui/runtime/plugin-error-runtime.ts';
import {
  createPluginUiRegistry,
  type PluginUiRegistry,
} from '../../ui/runtime/plugin-runtime-registry-core.ts';
import type { WireClient } from '../api/index.ts';
import { createBrowserStorage, type KeyValueStorage } from '../runtime/storage.ts';
import { type ActionsRuntime, createActionsRuntime } from './actions-core.ts';
import { createPluginCapabilityStore, type PluginCapabilityStore } from './capabilities-core.ts';
import { type ChangeExtractorRuntime, createChangeExtractorRuntime } from './change-extractors-core.ts';
import { type CommandRuntime, createCommandRuntime } from './command-bus-core.ts';
import {
  type ComposerArtifactContent,
  createComposerAttachmentRuntime,
  type DrainPendingComposerArtifactsOptions,
  type PendingComposerArtifact,
} from './composer-attachments-core.ts';
import {
  type ComposerDraft,
  type ComposerInterceptorRegistration,
  type ComposerPromptDispatch,
  createComposerInterceptRuntime,
} from './composer-intercept-core.ts';
import { type ClientExtensionPoints, createClientExtensionPoints } from './extension-points-core.ts';
import { createHostStore, type HostStoreController, type HostStoreSnapshot } from './host-store-core.ts';
import {
  type ComposerAttachmentCapability,
  createScopeRuntime,
  type ScopeRuntime,
} from './scope-tree-core.ts';
import { createSessionExtensionRuntime, type SessionExtensionRuntime } from './session-ext-core.ts';
import { createPluginSettingsStore, type PluginSettingsStore } from './storage-core.ts';
import { createThemeRuntime, type StyleLayerPort, type ThemeRuntime } from './theme-registry-core.ts';
import { createToolRendererRuntime, type ToolRendererRuntime } from './tool-renderers-core.ts';

export interface ClientExtensionRuntime {
  readonly registry: ExtensionPointRegistry;
  readonly points: ClientExtensionPoints;
  createPoint<TSpec, TContext = unknown>(
    descriptor: ExtensionPointDescriptor<TSpec, TContext>,
  ): ExtensionPoint<TSpec, TContext>;
  getPoint<TSpec = unknown, TContext = unknown>(id: string): ExtensionPoint<TSpec, TContext> | undefined;
  listPoints(): readonly ExtensionPoint<unknown, unknown>[];
  dispose(): void;
}

export interface RuntimeEventsHub {
  readonly subscribe: (listener: (item: StreamItem) => void) => () => void;
}

export interface ClientTransportPorts {
  readonly client?: WireClient | undefined;
  readonly events?: RuntimeEventsHub | undefined;
  attach(ports: {
    readonly client?: WireClient | null | undefined;
    readonly events?: RuntimeEventsHub | null | undefined;
  }): void;
  setClient(client: WireClient | null): void;
  setEvents(events: RuntimeEventsHub | null): void;
  dispose(): void;
}

export interface ComposerRuntime {
  enqueue(input: Omit<PendingComposerArtifact, 'id' | 'createdAt'>, now?: number): string;
  subscribeArtifacts(listener: () => void): () => void;
  take(now?: number): PendingComposerArtifact[];
  discard(id: string): boolean;
  count(now?: number): number;
  clear(): void;
  attach(
    capability: ComposerAttachmentCapability,
    input: ComposerArtifactContent,
  ): Promise<UploadedAttachment>;
  drain(
    capability: ComposerAttachmentCapability,
    options?: DrainPendingComposerArtifactsOptions,
  ): Promise<void>;
  registerInterceptor(registration: ComposerInterceptorRegistration): () => void;
  getInterceptors(): readonly ComposerInterceptorRegistration[];
  runInterceptors(initial: ComposerDraft, submit: (draft: ComposerDraft) => Promise<void>): Promise<boolean>;
  subscribePromptDispatch(listener: (request: ComposerPromptDispatch) => void): () => void;
  dispatchPrompt(request: ComposerPromptDispatch): boolean;
  clearPendingArtifacts(): void;
  dispose(): void;
}

export interface CreateClientRuntimeOptions {
  readonly storage?: KeyValueStorage;
  readonly client?: WireClient;
  readonly events?: RuntimeEventsHub;
  readonly displayAdapter?: DisplayAdapter;
  readonly displayEnhancers?: DisplayRenderEnhancers;
  readonly displayNodeRenderers?: DisplayNodeRenderersInitial;
  readonly styleLayer?: StyleLayerPort;
  readonly uiHandlers?: {
    readonly onDisablePlugin?: DisablePluginHandler | null;
    readonly onPluginError?: PluginUiErrorHandler | null;
  };
  readonly clock?: () => number;
  readonly initialHostState?: Partial<HostStoreSnapshot>;
}

export interface ClientRuntime {
  readonly hostStore: HostStoreController;
  readonly scopes: ScopeRuntime;
  readonly capabilities: PluginCapabilityStore;
  readonly settings: PluginSettingsStore;
  readonly extensions: ClientExtensionRuntime;
  readonly actions: ActionsRuntime;
  readonly commands: CommandRuntime;
  readonly changeExtractors: ChangeExtractorRuntime;
  readonly toolRenderers: ToolRendererRuntime;
  readonly sessionExtensions: SessionExtensionRuntime;
  readonly ui: PluginUiRegistry;
  readonly display: DisplayRuntime;
  readonly theme: ThemeRuntime;
  readonly errors: PluginUiErrorRuntime;
  readonly composer: ComposerRuntime;
  readonly motion: MotionRuntime;
  readonly storage: KeyValueStorage;
  readonly transport: ClientTransportPorts;
  readonly clock: () => number;
  readonly nextId: (prefix: string) => string;
  readonly dispose: () => void;
}

export function createClientRuntime(options: CreateClientRuntimeOptions = {}): ClientRuntime {
  const storage = options.storage ?? createBrowserStorage();
  const clock = options.clock ?? (() => Date.now());
  let idCounter = 0;
  const nextId = (prefix: string): string => `${prefix}:${++idCounter}`;

  const errors = createPluginUiErrorRuntime(options.uiHandlers ?? {});
  const hostStore = createHostStore(options.initialHostState);
  const scopes = createScopeRuntime();
  const capabilities = createPluginCapabilityStore();
  const settings = createPluginSettingsStore();

  const registry = createExtensionPointRegistry();
  const points = createClientExtensionPoints(registry);
  const extensions: ClientExtensionRuntime = {
    registry,
    points,
    createPoint: (descriptor) => registry.create(descriptor),
    getPoint: (id) => registry.get(id),
    listPoints: () => registry.list(),
    dispose: () => registry.dispose(),
  };

  const actions = createActionsRuntime(points.action);
  const commands = createCommandRuntime({
    points: {
      command: points.command,
      commandInterceptor: points.commandInterceptor,
      keybinding: points.keybinding,
    },
    hostStore,
    scopes,
  });
  const changeExtractors = createChangeExtractorRuntime(points.changeExtractor);
  const toolRenderers = createToolRendererRuntime(points.toolRenderer);
  const sessionExtensions = createSessionExtensionRuntime(points.sessionFilter, points.sessionSort);
  const ui = createPluginUiRegistry();
  const display = createDisplayRuntime({
    ...(options.displayAdapter !== undefined ? { adapter: options.displayAdapter } : {}),
    ...(options.displayEnhancers !== undefined ? { enhancers: options.displayEnhancers } : {}),
    ...(options.displayNodeRenderers !== undefined ? { nodeRenderers: options.displayNodeRenderers } : {}),
    onError: (event) => errors.report(event),
  });
  const theme = createThemeRuntime({
    extensionPoint: points.theme,
    ...(options.styleLayer !== undefined ? { styleLayer: options.styleLayer } : {}),
    nextId,
  });
  const motion = createMotionRuntime();

  const attachments = createComposerAttachmentRuntime({ clock });
  const intercept = createComposerInterceptRuntime(points.composerInterceptor);
  const composer: ComposerRuntime = {
    enqueue: attachments.enqueue,
    subscribeArtifacts: attachments.subscribe,
    take: attachments.take,
    discard: attachments.discard,
    count: attachments.count,
    clear: attachments.clear,
    attach: attachments.attach,
    drain: attachments.drain,
    registerInterceptor: intercept.register,
    getInterceptors: intercept.list,
    runInterceptors: intercept.run,
    subscribePromptDispatch: intercept.subscribePromptDispatch,
    dispatchPrompt: intercept.dispatchPrompt,
    clearPendingArtifacts: attachments.clear,
    dispose() {
      attachments.dispose();
      intercept.dispose();
    },
  };

  let transportClient = options.client;
  let transportEvents = options.events;
  const transport: ClientTransportPorts = {
    get client() {
      return transportClient;
    },
    get events() {
      return transportEvents;
    },
    attach(ports) {
      if (ports.client !== undefined) transportClient = ports.client ?? undefined;
      if (ports.events !== undefined) transportEvents = ports.events ?? undefined;
    },
    setClient(client) {
      transportClient = client ?? undefined;
    },
    setEvents(events) {
      transportEvents = events ?? undefined;
    },
    dispose() {
      transportClient = undefined;
      transportEvents = undefined;
    },
  };

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    const run = (label: string, fn: () => void): void => {
      try {
        fn();
      } catch (error) {
        // Runtime teardown is best-effort across independent slices.
        void label;
        void error;
      }
    };
    run('toolRenderers', () => toolRenderers.dispose());
    run('changeExtractors', () => changeExtractors.dispose());
    run('composer', () => composer.dispose());
    run('sessionExtensions', () => sessionExtensions.dispose());
    run('theme', () => theme.dispose());
    run('display', () => display.dispose());
    run('errors', () => errors.dispose());
    run('ui', () => ui.dispose());
    run('motion', () => motion.dispose());
    run('extensions', () => extensions.dispose());
    run('settings', () => settings.dispose());
    run('capabilities', () => capabilities.dispose());
    run('scopes', () => scopes.dispose());
    run('hostStore', () => hostStore.dispose());
    run('transport', () => transport.dispose());
  };

  return {
    hostStore,
    scopes,
    capabilities,
    settings,
    extensions,
    actions,
    commands,
    changeExtractors,
    toolRenderers,
    sessionExtensions,
    ui,
    display,
    theme,
    errors,
    composer,
    motion,
    storage,
    transport,
    clock,
    nextId,
    dispose,
  };
}
