import { attachComposerArtifact } from './composer-attachments.ts';
import type { ComposerPromptMode, ComposerSubmitInterceptor } from './composer-intercept.ts';
import {
  ComposerAttachmentCapabilityToken,
  type ScopeSnapshot,
  TextBufferCapabilityToken,
} from './scope-tree.ts';
import type { SdkFactoryContext } from './sdk-build.ts';
import type { ClientPluginSdk } from './sdk-types.ts';
import {
  contributeThreadEventFolder,
  type ThreadEventFolderReducer,
  type ThreadEventFolderRegistration,
} from './thread-events.ts';

export type ComposerApi = ClientPluginSdk['composer'];

function enqueueArtifactFromInput(
  runtime: SdkFactoryContext['runtime'],
  input: Parameters<ComposerApi['attachArtifact']>[0],
): string {
  const optional = {
    ...(input.mediaType !== undefined ? { mediaType: input.mediaType } : {}),
    ...(input.targetSessionId !== undefined ? { targetSessionId: input.targetSessionId } : {}),
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.detail !== undefined ? { detail: input.detail } : {}),
    ...(input.descriptor !== undefined ? { descriptor: input.descriptor } : {}),
    ...(input.buildContext !== undefined ? { buildContext: input.buildContext } : {}),
    ...(input.buildReference !== undefined ? { buildReference: input.buildReference } : {}),
  };
  return runtime.composer.enqueue({ blob: input.blob, fileName: input.fileName, ...optional });
}

function resolveArtifactCapability(
  runtime: SdkFactoryContext['runtime'],
  input: Parameters<ComposerApi['attachArtifact']>[0],
) {
  if (input.queueOnly === true) return undefined;
  const active = runtime.scopes.active();
  return (
    runtime.scopes.resolve(ComposerAttachmentCapabilityToken, input.scope) ??
    runtime.scopes.resolve(ComposerAttachmentCapabilityToken, {
      surface: 'composer',
      ...(active.sessionId !== undefined ? { sessionId: active.sessionId } : {}),
    })
  );
}

/** Composer interception, prompt loading, and artifact attachment namespace factory. */
export function createComposerApi(ctx: SdkFactoryContext): ComposerApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    interceptSubmit: (
      handler: ComposerSubmitInterceptor,
      opts?: { readonly priority?: number; readonly id?: string },
    ) => {
      if (!gate.requireFeature('composer.interceptSubmit')) return gate.withheld;
      return track(
        runtime.composer.registerInterceptor({
          id: opts?.id ?? runtime.nextId(`${pluginId}:interceptor`),
          priority: opts?.priority ?? 0,
          pluginId,
          handler,
        }),
      );
    },
    loadPrompt: (
      text: string,
      opts?: {
        readonly mode?: ComposerPromptMode;
        readonly onBusy?: 'queue' | 'steer';
        readonly scope?: ScopeSnapshot;
      },
    ) => {
      if (!gate.requireFeature('composer.loadPrompt')) return false;
      if (text.trim() === '') return false;
      const buffer = runtime.scopes.resolve(TextBufferCapabilityToken, opts?.scope);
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
      return runtime.composer.dispatchPrompt({
        text,
        mode: opts?.mode ?? 'replace',
        ...(opts?.onBusy !== undefined ? { onBusy: opts.onBusy } : {}),
      });
    },
    attachArtifact: async (input) => {
      if (!gate.requireFeature('composer.attachArtifact')) {
        throw new Error("Plugin lacks the 'composer:providers' capability required to attach artifacts.");
      }
      const capability = resolveArtifactCapability(runtime, input);
      if (capability === undefined) {
        return { status: 'queued', queuedId: enqueueArtifactFromInput(runtime, input) };
      }
      const uploaded = await attachComposerArtifact(capability, input);
      return { status: 'attached', uploaded };
    },
    registerArtifactResolver: (kind, resolver) => {
      if (!gate.requireFeature('composer.registerArtifactResolver')) return gate.withheld;
      return track(runtime.composer.registerDescriptorResolver(kind, resolver));
    },
  };
}

export type ThreadApi = ClientPluginSdk['thread'];

/** Thread event-folder contribution namespace factory. */
export function createThreadApi(ctx: SdkFactoryContext): ThreadApi {
  const { runtime, pluginId, gate, track } = ctx;
  const point = runtime.extensions.points.threadEventFolder;
  return {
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
      if (!gate.requireFeature('thread.addEventFolder')) return gate.withheld;
      if (typeof folder === 'function') {
        return track(
          contributeThreadEventFolder<TState | null>(point, {
            id: runtime.nextId(`${pluginId}:folder`),
            pluginId,
            initial: null,
            reduce: folder as ThreadEventFolderReducer<TState | null>,
          }),
        );
      }
      return track(
        contributeThreadEventFolder<TState>(point, {
          id: folder.id ?? runtime.nextId(`${pluginId}:folder`),
          pluginId: 'pluginId' in folder ? folder.pluginId : pluginId,
          initial: (folder.initial ?? null) as TState,
          reduce: folder.reduce,
        }),
      );
    },
  };
}
