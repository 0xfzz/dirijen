import type { PaneTemplateSpec, StreamItem } from '../../contracts/api.ts';
import type { DisplayAdapter } from '../../display/registry.ts';
import type { DisplayTranslator } from '../../display/types.ts';
import type { PluginCapability } from '../../plugins/manifest.ts';
import {
  type ComponentOverrideRegistration,
  registerComponentOverride,
  registerSlotItem,
  type SlotItem,
} from '../../ui/runtime/plugin-runtime-registry.ts';
import type { WireClient } from '../api/index.ts';
import type { EventStream, OpenSseStreamOptions } from '../runtime/http-transport.ts';
import {
  type ComposerPromptMode,
  type ComposerSubmitInterceptor,
  dispatchComposerPrompt,
  registerComposerInterceptor,
} from './composer-intercept.ts';
import { type InspectorPanelRegistration, registerInspectorPanel } from './inspector-panels.ts';
import { registerPaneTemplate } from './pane-templates.ts';
import {
  registerSessionFilter,
  registerSessionSort,
  type SessionFilterExtension,
  type SessionSortExtension,
} from './session-ext.ts';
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

/**
 * Effective capability grants per plugin, set by the host before a plugin's
 * `activate` runs (see `packages/web/src/client/plugins/bootstrap.ts`). A plugin
 * id with no entry stays unrestricted so host-provided SDKs that predate grants
 * keep working.
 */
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

export interface ClientPluginSdk {
  readonly pluginId?: string;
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
  };
  readonly composer: {
    interceptSubmit: (
      handler: ComposerSubmitInterceptor,
      options?: { readonly priority?: number; readonly id?: string },
    ) => () => void;
    loadPrompt: (
      text: string,
      options?: { readonly mode?: ComposerPromptMode; readonly onBusy?: 'queue' | 'steer' },
    ) => boolean;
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
  readonly theme: {
    registerTheme: (theme: DirijenTheme) => () => void;
    injectCssLayer: (css: string, layerId?: string) => () => void;
  };
  readonly panes?: {
    registerTemplate: (spec: PaneTemplateSpec, options?: { readonly order?: number }) => () => void;
  };
  disposeAll: () => void;
}

export function createClientPluginSdk(options: {
  displayAdapter: DisplayAdapter;
  pluginId?: string;
  /** Explicit grants; when omitted the host grant store for `pluginId` is used. */
  capabilities?: readonly PluginCapability[];
  client?: Pick<WireClient, 'call' | 'openSseStream'>;
  events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
}): ClientPluginSdk {
  const sdkPluginId = options.pluginId ?? 'plugin';
  const grantedCapabilities: ReadonlySet<PluginCapability> | undefined =
    options.capabilities !== undefined
      ? new Set(options.capabilities)
      : getClientPluginCapabilities(options.pluginId);
  const allowed = (capability: PluginCapability): boolean =>
    grantedCapabilities === undefined || grantedCapabilities.has(capability);
  /** A withheld registration is inert: plugin code can never reach a surface it was not granted. */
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
        ...(item.when !== undefined ? { when: item.when } : {}),
        render: item.render,
      }),
    );
  };

  const eventsHub = options.events;
  const clientCall = options.client?.call;
  const clientStream = options.client?.openSseStream;

  const sdk: ClientPluginSdk = {
    ...(options.pluginId !== undefined ? { pluginId: options.pluginId } : {}),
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
        return track(registerInspectorPanel({ ...registration, pluginId: sdkPluginId }));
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
          },
        }
      : {}),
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
        return dispatchComposerPrompt({
          text,
          mode: opts?.mode ?? 'replace',
          ...(opts?.onBusy !== undefined ? { onBusy: opts.onBusy } : {}),
        });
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
