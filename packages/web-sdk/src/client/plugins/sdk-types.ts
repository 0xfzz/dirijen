import type { ReactNode } from 'react';
import type { PaneTemplateSpec, StreamItem, UploadedAttachment } from '../../contracts/api.ts';
import type { PromptReference } from '../../contracts/prompt-reference.ts';
import type { SurfacePropsOf } from '../../contracts/surfaces.ts';
import type { DisplayAdapter } from '../../display/registry.ts';
import type {
  DisplayNodeRenderer,
  DisplayNodeRendererRegistrationOptions,
  DisplayTranslator,
} from '../../display/types.ts';
import type { PluginCapability, PluginLayer } from '../../plugins/manifest.ts';
import type { ExtensionContributionInput, ExtensionPoint } from '../../shared/extension-registry.ts';
import type { ComponentOverrideRegistration, SlotItem } from '../../ui/runtime/plugin-runtime-registry.ts';
import type { ApiCallRequest } from '../api/call.ts';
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
import type { ActionContributionSpec } from './actions.ts';
import type { PluginChangeExtractor } from './change-extractors.ts';
import type { CommandDefinition, CommandInterceptor, KeybindingRegistration } from './command-bus.ts';
import type {
  ComposerArtifactDescriptor,
  ComposerArtifactDescriptorResolver,
} from './composer-attachments-core.ts';
import type { ComposerPromptMode, ComposerSubmitInterceptor } from './composer-intercept.ts';
import type { OverlayPageSpec } from './extension-points.ts';
import type { HostStore } from './host-store.ts';
import type { InspectorPanelRegistration } from './inspector-panels.ts';
import type { ClientRuntime } from './runtime.ts';
import type { CapabilityToken, ScopeSnapshot } from './scope-tree.ts';
import type { SessionFilterExtension, SessionSortExtension } from './session-ext.ts';
import type { PluginSettingsAccess, PluginStorageAccess } from './storage.ts';
import type { DirijenTheme } from './theme-registry.ts';
import type { ThreadEventFolderReducer, ThreadEventFolderRegistration } from './thread-events.ts';
import type { ToolRendererSpec } from './tool-renderers-core.ts';

export type PluginSessionPort = Pick<WireClient, keyof SessionApi>;
export type PluginWorkspacePort = Pick<WireClient, keyof WorkspaceApi>;
export type PluginPanePort = Pick<WireClient, keyof PaneApi>;
export type PluginAttentionPort = Pick<WireClient, keyof AttentionApi>;
export type PluginFilesPort = Pick<WireClient, keyof FilesApi>;
export type PluginGitPort = Pick<WireClient, keyof GitApi>;
export type PluginAdapterPort = Pick<WireClient, keyof AdapterApi>;
export type PluginCoordinationPort = Pick<WireClient, keyof CoordinationApi>;
export type PluginRecipesPort = Pick<
  WireClient,
  'coordinationRecipes' | 'coordinationRecipe' | 'upsertCoordinationRecipe' | 'removeCoordinationRecipe'
>;
export type PluginSystemPort = Pick<WireClient, keyof SystemApi>;
export type PluginAttachmentsPort = Pick<WireClient, keyof AttachmentsApi>;

export interface PluginWireClientSlices {
  readonly sessions: PluginSessionPort;
  readonly workspaces: PluginWorkspacePort;
  readonly panes: PluginPanePort;
  readonly attention: PluginAttentionPort;
  readonly files: PluginFilesPort;
  readonly git: PluginGitPort;
  readonly adapters: PluginAdapterPort;
  readonly coordination: PluginCoordinationPort;
  readonly system: PluginSystemPort;
  readonly attachments: PluginAttachmentsPort;
}

export interface ComposerArtifactAttachInput {
  readonly blob: Blob;
  readonly fileName: string;
  readonly mediaType?: string | undefined;
  /** Optional explicit destination session id; omitted queues in the Pending bar. */
  readonly targetSessionId?: string | undefined;
  /** Short human-readable label displayed in the Pending bar. */
  readonly label?: string | undefined;
  /** Secondary context shown in the Pending bar (e.g. URL or device name). */
  readonly detail?: string | undefined;
  /** Serializable descriptor used to rebuild references after a full page reload. */
  readonly descriptor?: ComposerArtifactDescriptor | undefined;
  /** Render context from the host-returned attachment (including workspacePath). */
  readonly buildContext?: ((uploaded: UploadedAttachment) => string) | undefined;
  /** Build a structured mention reference (annotation, etc.) from the attachment. */
  readonly buildReference?: ((uploaded: UploadedAttachment) => PromptReference) | undefined;
  readonly scope?: ScopeSnapshot | undefined;
  /** When true, always enqueue for the target session / Pending bar even if a composer is mounted. */
  readonly queueOnly?: boolean | undefined;
}

export type ComposerArtifactAttachResult =
  | { readonly status: 'attached'; readonly uploaded: UploadedAttachment }
  | { readonly status: 'queued'; readonly queuedId: string };

/** Diagnostic record emitted whenever a plugin contribution is refused. */
export interface PluginCapabilityDenial {
  readonly pluginId: string;
  readonly feature: string;
  readonly requiredCapabilities: readonly PluginCapability[];
  readonly reason: 'missing_capability' | 'unknown_extension_point';
}

/** Per-SDK capability denial log for observability/tests. */
export interface PluginSdkDiagnostics {
  readonly denials: () => readonly PluginCapabilityDenial[];
}

/** Raw host call port: object-parameterized with a legacy positional overload. */
export interface PluginRawCall {
  <T = unknown>(request: ApiCallRequest<T>): Promise<T>;
  /** @deprecated Positional overload retained for existing plugin packages. */
  <T = unknown>(method: string, path: string, body?: unknown, asText?: boolean): Promise<T>;
}

export interface ClientPluginSdk {
  readonly pluginId?: string;
  readonly store: HostStore;
  readonly settings: PluginSettingsAccess;
  readonly storage: PluginStorageAccess;
  readonly diagnostics?: PluginSdkDiagnostics;
  readonly display: {
    readonly adapter: DisplayAdapter;
    registerTranslator: <TPayload = unknown>(translator: DisplayTranslator<TPayload>) => () => void;
    registerNodeRenderer: (
      type: string,
      renderer: DisplayNodeRenderer,
      options?: DisplayNodeRendererRegistrationOptions,
    ) => () => void;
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
    /** Protected surfaces reject wrap, replace and disable; see `listSurfaces()`. */
    wrap: <Id extends string>(
      targetId: Id,
      wrapper: (
        props: SurfacePropsOf<Id> & { Original: (props: Partial<SurfacePropsOf<Id>>) => ReactNode },
      ) => ReactNode,
      options?: { readonly priority?: number },
    ) => () => void;
    replace: <Id extends string>(
      targetId: Id,
      component: (props: SurfacePropsOf<Id>) => ReactNode,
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
    readonly call: PluginRawCall;
    readonly openSseStream: <T>(opts: OpenSseStreamOptions<T>) => EventStream;
    openStream?: (path: string, opts?: { readonly signal?: AbortSignal | undefined }) => Promise<Response>;
  };
  /** Narrow per-domain interface-C client role ports backed by the host `WireClient`. */
  readonly client?: PluginWireClientSlices;
  /** Narrow custom recipe CRUD port (Settings → Recipes and recipe mention pickers). */
  readonly recipes?: PluginRecipesPort;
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
     * (full-page plugin routes), queue it for the chosen target or Pending bar.
     */
    attachArtifact: (input: ComposerArtifactAttachInput) => Promise<ComposerArtifactAttachResult>;
    /** Register a descriptor resolver so persisted artifacts hydrate cleanly after reload. */
    registerArtifactResolver?: (kind: string, resolver: ComposerArtifactDescriptorResolver) => () => void;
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
    registerToolRenderer: (
      spec: ToolRendererSpec,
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

export interface CreateClientPluginSdkOptions {
  /** Owning runtime; defaults to the installed default runtime during migration. */
  runtime?: ClientRuntime;
  displayAdapter?: DisplayAdapter;
  pluginId?: string;
  layer?: PluginLayer | (string & {});
  /** Explicit grants; when omitted the host grant store for `pluginId` is used. */
  capabilities?: readonly PluginCapability[];
  client?: Pick<WireClient, 'call' | 'openSseStream'> & Partial<Pick<WireClient, 'openBinaryStream'>>;
  events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  /** Optional diagnostic sink invoked for every refused contribution. */
  onCapabilityDenied?: (denial: PluginCapabilityDenial) => void;
}
