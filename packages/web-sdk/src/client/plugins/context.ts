import type { PaneTemplateSpec, StreamItem, UploadedAttachment } from '../../contracts/api.ts';
import type { PromptReference } from '../../contracts/prompt-reference.ts';
import type { DisplayAdapter } from '../../display/registry.ts';
import type { DisplayTranslator } from '../../display/types.ts';
import { hasGrantedCapability, type PluginCapability, type PluginLayer } from '../../plugins/manifest.ts';
import {
  type ExtensionContributionInput,
  type ExtensionPoint,
  getExtensionPoint,
} from '../../shared/extension-registry.ts';
import {
  type ComponentOverrideRegistration,
  registerComponentOverride,
  registerSlotItem,
  type SlotItem,
} from '../../ui/runtime/plugin-runtime-registry.ts';
import type {
  AdapterApi,
  AttachmentsApi,
  AttentionApi,
  CoordinationApi,
  FilesApi,
  GitApi,
  PaneApi,
  SessionApi,
  SystemApi,
  WireClient,
  WorkspaceApi,
} from '../api/index.ts';
import type { EventStream, OpenSseStreamOptions } from '../runtime/http-transport.ts';
import { type ActionContributionSpec, registerActionContribution } from './actions.ts';
import { type PluginChangeExtractor, registerChangeExtractor } from './change-extractors.ts';
import {
  type CommandDefinition,
  type CommandInterceptor,
  executeCommand,
  type KeybindingRegistration,
  listRegisteredCommands,
  registerCommand,
  registerCommandInterceptor,
  registerKeybinding,
} from './command-bus.ts';
import { attachComposerArtifact, enqueueComposerArtifact } from './composer-attachments.ts';
import {
  type ComposerPromptMode,
  type ComposerSubmitInterceptor,
  dispatchComposerPrompt,
  registerComposerInterceptor,
} from './composer-intercept.ts';
import { type OverlayPageSpec, overlayPageExtensionPoint } from './extension-points.ts';
import { getHostStore, type HostStore } from './host-store.ts';
import { type InspectorPanelRegistration, registerInspectorPanel } from './inspector-panels.ts';
import { registerPaneTemplate } from './pane-templates.ts';
import {
  type CapabilityToken,
  ComposerAttachmentCapabilityToken,
  getActiveScope,
  provideScopedCapability,
  resolveScopedCapability,
  type ScopeSnapshot,
  TextBufferCapabilityToken,
} from './scope-tree.ts';
import {
  registerSessionFilter,
  registerSessionSort,
  type SessionFilterExtension,
  type SessionSortExtension,
} from './session-ext.ts';
import {
  createPluginSettingsAccess,
  createPluginStorageAccess,
  type PluginSettingsAccess,
  type PluginStorageAccess,
} from './storage.ts';
import { type DirijenTheme, injectCssLayer, registerTheme } from './theme-registry.ts';
import {
  registerThreadEventFolder,
  type ThreadEventFolderReducer,
  type ThreadEventFolderRegistration,
} from './thread-events.ts';

let nextAutoId = 1;
function allocId(prefix: string): string {
  const seq = nextAutoId;
  nextAutoId += 1;
  return `${prefix}:${seq}`;
}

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

const clientPluginCapabilities = new Map<string, ReadonlySet<PluginCapability>>();

/** Record a plugin's effective grants; the returned disposer clears them. */
export function setClientPluginCapabilities(
  pluginId: string,
  capabilities: readonly PluginCapability[],
): () => void {
  const previous = clientPluginCapabilities.get(pluginId);
  clientPluginCapabilities.set(pluginId, new Set(capabilities));
  return () => {
    if (previous === undefined) clientPluginCapabilities.delete(pluginId);
    else clientPluginCapabilities.set(pluginId, previous);
  };
}

export function getClientPluginCapabilities(
  pluginId: string | undefined,
): ReadonlySet<PluginCapability> | undefined {
  return pluginId === undefined ? undefined : clientPluginCapabilities.get(pluginId);
}

export interface PluginWireClientSlices {
  readonly sessions: SessionApi;
  readonly workspaces: WorkspaceApi;
  readonly panes: PaneApi;
  readonly attention: AttentionApi;
  readonly files: FilesApi;
  readonly git: GitApi;
  readonly adapters: AdapterApi;
  readonly coordination: CoordinationApi;
  readonly system: SystemApi;
  readonly attachments: AttachmentsApi;
}

export interface ComposerArtifactAttachInput {
  readonly blob: Blob;
  readonly fileName: string;
  readonly mediaType?: string | undefined;
  /** Render context from the host-returned attachment (including workspacePath). */
  readonly buildContext?: ((uploaded: UploadedAttachment) => string) | undefined;
  /** Build a structured mention reference (annotation, etc.) from the attachment. */
  readonly buildReference?: ((uploaded: UploadedAttachment) => PromptReference) | undefined;
  readonly scope?: ScopeSnapshot | undefined;
}

const activeScope = (): ScopeSnapshot => getActiveScope();

export type ComposerArtifactAttachResult =
  | { readonly status: 'attached'; readonly uploaded: UploadedAttachment }
  | { readonly status: 'queued'; readonly queuedId: string };

export interface ClientPluginSdk {
  readonly pluginId?: string;
  readonly store: HostStore;
  readonly settings: PluginSettingsAccess;
  readonly storage: PluginStorageAccess;
  readonly display: {
    readonly adapter: DisplayAdapter;
    registerTranslator: <TPayload = unknown>(translator: DisplayTranslator<TPayload>) => () => void;
  };
  readonly ui: {
    registerComponentOverride: (registration: {
      readonly targetId: string;
      readonly mode: ComponentOverrideRegistration['mode'];
      readonly priority?: number;
      readonly pluginId?: string;
      readonly component?: ComponentOverrideRegistration['component'];
      readonly wrapper?: ComponentOverrideRegistration['wrapper'];
    }) => () => void;
    registerSlotItem: (item: {
      readonly slotId: string;
      readonly id: string;
      readonly order?: number;
      readonly pluginId?: string;
      readonly when?: SlotItem['when'];
      readonly render: SlotItem['render'];
    }) => () => void;
    wrap: (
      targetId: string,
      wrapper: NonNullable<ComponentOverrideRegistration['wrapper']>,
      options?: { readonly priority?: number },
    ) => () => void;
    replace: (
      targetId: string,
      component: NonNullable<ComponentOverrideRegistration['component']>,
      options?: { readonly priority?: number },
    ) => () => void;
    disable: (targetId: string, options?: { readonly priority?: number }) => () => void;
    slot: (
      slotId: string,
      item: {
        readonly id?: string;
        readonly order?: number;
        readonly when?: SlotItem['when'];
        readonly render: SlotItem['render'];
      },
    ) => () => void;
    panel: (registration: Omit<InspectorPanelRegistration, 'pluginId'>) => () => void;
  };
  /** Host event bus (interface C SSE items) so panels can react without polling. */
  readonly events?: {
    readonly subscribe: (listener: (item: StreamItem) => void) => () => void;
  };
  /** Raw wire ports for plugin-owned routes; both are host-authenticated. */
  readonly api?: {
    readonly call: <T>(method: string, path: string, body?: unknown, asText?: boolean) => Promise<T>;
    readonly openSseStream: <T>(opts: OpenSseStreamOptions<T>) => EventStream;
    openStream?: (path: string, opts?: { readonly signal?: AbortSignal | undefined }) => Promise<Response>;
  };
  /** Typed interface-C domain client slices backed by the host `WireClient`. */
  readonly client?: PluginWireClientSlices;
  readonly scopes: {
    readonly active: () => ScopeSnapshot;
    readonly resolve: <TCapability>(
      token: CapabilityToken<TCapability>,
      explicitScope?: ScopeSnapshot,
    ) => TCapability | undefined;
    readonly provide: <TCapability>(
      token: CapabilityToken<TCapability>,
      scope: ScopeSnapshot,
      instance: TCapability,
    ) => () => void;
  };
  readonly commands: {
    readonly register: (
      definition: CommandDefinition,
      options?: { readonly priority?: number; readonly order?: number },
    ) => () => void;
    readonly intercept: (
      commandId: string,
      handler: CommandInterceptor,
      options?: { readonly id?: string; readonly priority?: number },
    ) => () => void;
    readonly execute: (commandId: string, args?: unknown, explicitScope?: ScopeSnapshot) => Promise<unknown>;
    readonly list: () => readonly CommandDefinition[];
  };
  readonly keybindings: {
    readonly register: (binding: KeybindingRegistration) => () => void;
  };
  readonly actions: {
    readonly contribute: (
      spec: ActionContributionSpec,
      options?: { readonly priority?: number },
    ) => () => void;
  };
  readonly composer: {
    interceptSubmit: (
      handler: ComposerSubmitInterceptor,
      options?: { readonly priority?: number; readonly id?: string },
    ) => () => void;
    loadPrompt: (
      text: string,
      options?: {
        readonly mode?: ComposerPromptMode;
        readonly onBusy?: 'queue' | 'steer';
        readonly scope?: ScopeSnapshot;
      },
    ) => boolean;
    /**
     * Upload an artifact to the active composer's session, render its context
     * from the returned attachment, and attach both. When no composer is mounted
     * (full-page plugin routes), queue it for the next composer mount.
     */
    attachArtifact: (input: ComposerArtifactAttachInput) => Promise<ComposerArtifactAttachResult>;
  };
  readonly thread: {
    addEventFolder: <TState = unknown>(
      folder:
        | ThreadEventFolderRegistration<TState>
        | ThreadEventFolderReducer<TState>
        | {
            readonly id?: string;
            readonly initial?: TState;
            readonly reduce: ThreadEventFolderReducer<TState>;
          },
    ) => () => void;
  };
  readonly sessions: {
    extendFilter: (filter: SessionFilterExtension, options?: { readonly id?: string }) => () => void;
    extendSort: (sort: SessionSortExtension, options?: { readonly id?: string }) => () => void;
  };
  /**
   * Transcript contributions.
   *
   * `registerChangeExtractor` lets a plugin teach the transcript how ITS harness
   * spells a file change, instead of the host hardcoding a vendor branch.
   */
  readonly transcript: {
    registerChangeExtractor: (
      extractor: PluginChangeExtractor,
      options?: { readonly id?: string; readonly priority?: number },
    ) => () => void;
  };
  readonly theme: {
    registerTheme: (theme: DirijenTheme) => () => void;
    injectCssLayer: (css: string, layerId?: string) => () => void;
  };
  readonly panes?: {
    registerTemplate: (spec: PaneTemplateSpec, options?: { readonly order?: number }) => () => void;
  };
  readonly pages: {
    register: (
      spec: OverlayPageSpec,
      options?: { readonly order?: number; readonly priority?: number },
    ) => () => void;
  };
  readonly extensions: {
    contribute: <TSpec, TContext = unknown>(
      point: ExtensionPoint<TSpec, TContext> | string,
      input: Omit<ExtensionContributionInput<TSpec, TContext>, 'pluginId' | 'sdk'>,
    ) => () => void;
  };
  disposeAll: () => void;
}

function buildWireSlices(client: unknown): PluginWireClientSlices | undefined {
  if (typeof client !== 'object' || client === null) return undefined;
  const candidate = client as Partial<WireClient>;
  if (
    typeof candidate.sessions !== 'function' ||
    typeof candidate.workspaces !== 'function' ||
    typeof candidate.panes !== 'function'
  ) {
    return undefined;
  }
  const full = candidate as WireClient;
  return Object.freeze<PluginWireClientSlices>({
    sessions: full,
    workspaces: full,
    panes: full,
    attention: full,
    files: full,
    git: full,
    adapters: full,
    coordination: full,
    system: full,
    attachments: full,
  });
}

export function createClientPluginSdk(options: {
  displayAdapter: DisplayAdapter;
  pluginId?: string;
  layer?: PluginLayer | string;
  /** Explicit grants; when omitted the host grant store for `pluginId` is used. */
  capabilities?: readonly PluginCapability[];
  client?: Pick<WireClient, 'call' | 'openSseStream'> & Partial<Pick<WireClient, 'openBinaryStream'>>;
  events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
}): ClientPluginSdk {
  const sdkPluginId = options.pluginId ?? 'plugin';
  const sdkPluginLayer: PluginLayer = normalizePluginLayer(options.layer);
  const grantedCapabilities: ReadonlySet<PluginCapability> | undefined =
    options.capabilities !== undefined
      ? new Set(options.capabilities)
      : getClientPluginCapabilities(options.pluginId);
  const allowed = (capability: PluginCapability): boolean =>
    grantedCapabilities === undefined || hasGrantedCapability(grantedCapabilities, capability);
  const allowedAny = (capabilities: readonly PluginCapability[]): boolean =>
    grantedCapabilities === undefined ||
    capabilities.some((cap) => hasGrantedCapability(grantedCapabilities, cap));
  const withheld: () => void = () => {};
  const disposers = new Set<() => void>();

  const track = (dispose: () => void): (() => void) => {
    disposers.add(dispose);
    return () => {
      if (disposers.delete(dispose)) dispose();
    };
  };

  const registerOverrideInternal = (registration: {
    readonly targetId: string;
    readonly mode: ComponentOverrideRegistration['mode'];
    readonly priority?: number;
    readonly pluginId?: string;
    readonly component?: ComponentOverrideRegistration['component'];
    readonly wrapper?: ComponentOverrideRegistration['wrapper'];
  }): (() => void) => {
    if (!allowed('ui:override')) return withheld;
    const owner = registration.pluginId ?? sdkPluginId;
    return track(
      registerComponentOverride({
        id: `${owner}:${registration.targetId}:${nextAutoId++}`,
        targetId: registration.targetId,
        mode: registration.mode,
        priority: registration.priority ?? 0,
        pluginId: owner,
        sdk,
        ...(registration.component !== undefined ? { component: registration.component } : {}),
        ...(registration.wrapper !== undefined ? { wrapper: registration.wrapper } : {}),
      }),
    );
  };

  const registerSlotInternal = (item: {
    readonly slotId: string;
    readonly id?: string;
    readonly order?: number;
    readonly pluginId?: string;
    readonly when?: SlotItem['when'];
    readonly render: SlotItem['render'];
  }): (() => void) => {
    if (!allowed('ui:slots')) return withheld;
    const owner = item.pluginId ?? sdkPluginId;
    return track(
      registerSlotItem({
        id: item.id ?? allocId(`${owner}:${item.slotId}`),
        slotId: item.slotId,
        order: item.order ?? 0,
        pluginId: owner,
        sdk,
        ...(item.when !== undefined ? { when: item.when } : {}),
        render: item.render,
      }),
    );
  };

  const eventsHub = options.events;
  const clientCall = options.client?.call;
  const clientStream = options.client?.openSseStream;
  const clientBinaryStream = options.client?.openBinaryStream;
  const clientSlices = buildWireSlices(options.client);
  const settingsAccess = createPluginSettingsAccess({
    pluginId: sdkPluginId,
    ...(options.client ? { client: options.client } : {}),
    ...(eventsHub ? { events: eventsHub } : {}),
    registerDisposer: track,
  });
  const storageAccess = createPluginStorageAccess({
    pluginId: sdkPluginId,
    allowedRemote: () => allowedAny(['storage:kv', 'wire:routes']),
    ...(options.client ? { client: options.client } : {}),
    ...(eventsHub ? { events: eventsHub } : {}),
    registerDisposer: track,
  });

  const sdk: ClientPluginSdk = {
    ...(options.pluginId !== undefined ? { pluginId: options.pluginId } : {}),
    store: getHostStore(),
    settings: settingsAccess,
    storage: storageAccess,
    display: {
      adapter: options.displayAdapter,
      registerTranslator: <TPayload = unknown>(translator: DisplayTranslator<TPayload>) => {
        if (!allowed('display:translate')) return withheld;
        const wrapped: DisplayTranslator = {
          ...(translator as DisplayTranslator),
          translate: (input, next) =>
            translator.translate(input as Parameters<DisplayTranslator<TPayload>['translate']>[0], next, sdk),
        };
        return track(options.displayAdapter.register(wrapped));
      },
    },
    ui: {
      registerComponentOverride: registerOverrideInternal,
      registerSlotItem: (item) => registerSlotInternal(item),
      wrap: (targetId, wrapper, opts) =>
        registerOverrideInternal({
          targetId,
          mode: 'wrap',
          wrapper,
          ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
        }),
      replace: (targetId, component, opts) =>
        registerOverrideInternal({
          targetId,
          mode: 'replace',
          component,
          ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
        }),
      disable: (targetId, opts) =>
        registerOverrideInternal({
          targetId,
          mode: 'disable',
          ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
        }),
      slot: (slotId, item) => registerSlotInternal({ ...item, slotId }),
      panel: (registration) => {
        if (!allowed('ui:slots')) return withheld;
        return track(registerInspectorPanel({ ...registration, pluginId: sdkPluginId, sdk }));
      },
    },
    ...(eventsHub
      ? {
          events: {
            subscribe: (listener) => track(eventsHub.subscribe(listener)),
          },
        }
      : {}),
    ...(clientCall && clientStream
      ? {
          api: {
            call: clientCall,
            openSseStream: (opts) => {
              const stream = clientStream(opts);
              track(() => stream.close());
              return stream;
            },
            ...(clientBinaryStream !== undefined
              ? { openStream: (path, opts) => clientBinaryStream(path, opts) }
              : {}),
          },
        }
      : {}),
    ...(clientSlices !== undefined ? { client: clientSlices } : {}),
    scopes: {
      active: () => getActiveScope(),
      resolve: (token, explicitScope) => resolveScopedCapability(token, explicitScope),
      provide: (token, scope, instance) => {
        if (!allowedAny(['ui:slots', 'ui:contribute', 'commands:register'])) return withheld;
        return track(provideScopedCapability(token, scope, instance));
      },
    },
    commands: {
      register: (definition, opts) => {
        if (!allowed('commands:register')) return withheld;
        return track(
          registerCommand(definition, {
            pluginId: sdkPluginId,
            ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
            ...(opts?.order !== undefined ? { order: opts.order } : {}),
          }),
        );
      },
      intercept: (commandId, handler, opts) => {
        if (!allowed('commands:register')) return withheld;
        return track(
          registerCommandInterceptor(commandId, handler, {
            pluginId: sdkPluginId,
            ...(opts?.id !== undefined ? { id: opts.id } : {}),
            ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
          }),
        );
      },
      execute: (commandId, args, explicitScope) => executeCommand(commandId, args, explicitScope),
      list: () => listRegisteredCommands(),
    },
    keybindings: {
      register: (binding) => {
        if (!allowed('commands:register')) return withheld;
        return track(registerKeybinding(binding, { pluginId: sdkPluginId }));
      },
    },
    actions: {
      contribute: (spec, opts) => {
        if (!allowed('ui:slots')) return withheld;
        return track(
          registerActionContribution(spec, {
            pluginId: sdkPluginId,
            ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
          }),
        );
      },
    },
    composer: {
      interceptSubmit: (handler, opts) => {
        if (!allowed('composer:providers')) return withheld;
        return track(
          registerComposerInterceptor({
            id: opts?.id ?? allocId(`${sdkPluginId}:interceptor`),
            priority: opts?.priority ?? 0,
            pluginId: sdkPluginId,
            handler,
          }),
        );
      },
      loadPrompt: (text, opts) => {
        if (!allowed('composer:providers')) return false;
        if (text.trim() === '') return false;
        const buffer = resolveScopedCapability(TextBufferCapabilityToken, opts?.scope);
        if (buffer !== undefined) {
          const mode = opts?.mode ?? 'replace';
          if (mode === 'send') {
            buffer.replace(text);
            buffer.submit(opts?.onBusy !== undefined ? { onBusy: opts.onBusy } : undefined);
          } else if (mode === 'append') {
            buffer.append(text);
            buffer.focus();
          } else {
            buffer.replace(text);
            buffer.focus();
          }
          return true;
        }
        return dispatchComposerPrompt({
          text,
          mode: opts?.mode ?? 'replace',
          ...(opts?.onBusy !== undefined ? { onBusy: opts.onBusy } : {}),
        });
      },
      attachArtifact: async (input) => {
        if (!allowed('composer:providers')) {
          throw new Error("Plugin lacks the 'composer:providers' capability required to attach artifacts.");
        }
        const capability =
          resolveScopedCapability(ComposerAttachmentCapabilityToken, input.scope) ??
          resolveScopedCapability(ComposerAttachmentCapabilityToken, {
            surface: 'composer',
            ...(activeScope().sessionId !== undefined ? { sessionId: activeScope().sessionId } : {}),
          });
        if (capability === undefined) {
          const queuedId = enqueueComposerArtifact({
            blob: input.blob,
            fileName: input.fileName,
            ...(input.mediaType !== undefined ? { mediaType: input.mediaType } : {}),
            ...(input.buildContext !== undefined ? { buildContext: input.buildContext } : {}),
            ...(input.buildReference !== undefined ? { buildReference: input.buildReference } : {}),
          });
          return { status: 'queued', queuedId };
        }
        const uploaded = await attachComposerArtifact(capability, input);
        return { status: 'attached', uploaded };
      },
    },
    thread: {
      addEventFolder: <TState = unknown>(
        folder:
          | ThreadEventFolderRegistration<TState>
          | ThreadEventFolderReducer<TState>
          | {
              readonly id?: string;
              readonly initial?: TState;
              readonly reduce: ThreadEventFolderReducer<TState>;
            },
      ) => {
        if (!allowed('display:translate')) return withheld;
        if (typeof folder === 'function') {
          return track(
            registerThreadEventFolder<TState | null>({
              id: allocId(`${sdkPluginId}:folder`),
              pluginId: sdkPluginId,
              initial: null,
              reduce: folder as ThreadEventFolderReducer<TState | null>,
            }),
          );
        }
        return track(
          registerThreadEventFolder<TState>({
            id: folder.id ?? allocId(`${sdkPluginId}:folder`),
            pluginId: 'pluginId' in folder ? folder.pluginId : sdkPluginId,
            initial: (folder.initial ?? null) as TState,
            reduce: folder.reduce,
          }),
        );
      },
    },
    sessions: {
      extendFilter: (filter, opts) => {
        if (!allowed('ui:slots')) return withheld;
        return track(
          registerSessionFilter({
            id: opts?.id ?? allocId(`${sdkPluginId}:filter`),
            pluginId: sdkPluginId,
            filter,
          }),
        );
      },
      extendSort: (sort, opts) => {
        if (!allowed('ui:slots')) return withheld;
        return track(
          registerSessionSort({
            id: opts?.id ?? allocId(`${sdkPluginId}:sort`),
            pluginId: sdkPluginId,
            sort,
          }),
        );
      },
    },
    transcript: {
      registerChangeExtractor: (extractor, opts) => {
        if (!allowed('display:translate')) return withheld;
        return track(
          registerChangeExtractor(
            {
              ...extractor,
              id: opts?.id ?? extractor.id ?? allocId(`${sdkPluginId}:extractor`),
              ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
            },
            { pluginId: sdkPluginId, layer: sdkPluginLayer },
          ),
        );
      },
    },
    theme: {
      registerTheme: (theme) => {
        if (!allowed('theme:register')) return withheld;
        return track(registerTheme(theme));
      },
      injectCssLayer: (css, layerId) => {
        if (!allowed('theme:register')) return withheld;
        return track(injectCssLayer(css, layerId ?? allocId(`${sdkPluginId}:layer`)));
      },
    },
    panes: {
      registerTemplate: (spec, opts) => {
        if (!allowed('ui:slots') && !allowed('ui:override')) return withheld;
        return track(
          registerPaneTemplate({
            ...spec,
            pluginId: sdkPluginId,
            ...(opts?.order !== undefined ? { order: opts.order } : {}),
          }),
        );
      },
    },
    pages: {
      register: (spec, opts) => {
        if (!allowedAny(['ui:pages', 'ui:slots'])) return withheld;
        return track(
          overlayPageExtensionPoint.contribute({
            id: spec.id,
            pluginId: sdkPluginId,
            sdk,
            priority: opts?.priority ?? 0,
            order: opts?.order ?? 100,
            spec,
          }),
        );
      },
    },
    extensions: {
      contribute: <TSpec, TContext = unknown>(
        pointOrId: ExtensionPoint<TSpec, TContext> | string,
        input: Omit<ExtensionContributionInput<TSpec, TContext>, 'pluginId' | 'sdk'>,
      ) => {
        const point =
          typeof pointOrId === 'string' ? getExtensionPoint<TSpec, TContext>(pointOrId) : pointOrId;
        if (!point) return withheld;
        const capReq = point.descriptor.capability;
        if (capReq !== undefined) {
          const list = Array.isArray(capReq) ? capReq : [capReq];
          if (!allowedAny(list)) return withheld;
        }
        return track(
          point.contribute({
            ...(input as ExtensionContributionInput<TSpec, TContext>),
            pluginId: sdkPluginId,
            sdk,
          } satisfies ExtensionContributionInput<TSpec, TContext>),
        );
      },
    },
    disposeAll: () => {
      for (const dispose of [...disposers].reverse()) {
        try {
          dispose();
        } catch {
          // Best-effort plugin cleanup.
        }
      }
      disposers.clear();
    },
  };

  return sdk;
}
