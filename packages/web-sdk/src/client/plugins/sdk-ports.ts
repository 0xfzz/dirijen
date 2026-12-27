import type { StreamItem } from '../../contracts/api.ts';
import { type ApiCallRequest, type HttpMethod, invokeWireCall } from '../api/call.ts';
import type { EventStream, OpenSseStreamOptions } from '../runtime/http-transport.ts';
import type {
  PluginAdapterPort,
  PluginAttachmentsPort,
  PluginAttentionPort,
  PluginCoordinationPort,
  PluginFilesPort,
  PluginGitPort,
  PluginPanePort,
  PluginRawCall,
  PluginRecipesPort,
  PluginSessionPort,
  PluginSystemPort,
  PluginWireClientSlices,
  PluginWorkspacePort,
} from './sdk-types.ts';

const ROLE_METHODS: { readonly [K in keyof PluginWireClientSlices]: readonly string[] } = {
  sessions: [
    'sessions',
    'session',
    'createSession',
    'deleteSession',
    'resumeLatest',
    'closeSession',
    'setModel',
    'setMode',
    'setEffort',
    'setConfig',
    'commands',
    'mcpServers',
    'prepareSession',
    'fork',
    'compact',
    'rollback',
    'rename',
    'archive',
    'setWorkspace',
    'shell',
    'stopTask',
    'seen',
    'interrupt',
    'steer',
    'resume',
    'prompt',
    'view',
    'recallPreview',
    'recallConfig',
    'updateRecallConfig',
    'rebuildRecallIndex',
    'resolvePointer',
    'messages',
    'messagesSnapshot',
    'nativeHistory',
    'resumeNative',
    'exportSession',
    'getDraft',
    'saveDraft',
    'deleteDraft',
    'promptHistory',
  ],
  workspaces: [
    'workspaces',
    'workspace',
    'createWorkspace',
    'updateWorkspace',
    'deleteWorkspace',
    'createWorktree',
    'deleteWorktree',
  ],
  panes: ['panes', 'pane', 'createPane', 'updatePane', 'deletePane'],
  attention: ['attention', 'answerAttention'],
  files: ['sessionFilesList', 'sessionFileRead', 'sessionFilesSearch', 'sessionFileDownloadUrl'],
  git: ['gitContext', 'gitHistory', 'gitStatus', 'gitPatch', 'gitBlob'],
  adapters: [
    'adapters',
    'adapter',
    'adapterModels',
    'adapterQuota',
    'adapterNative',
    'adapterCommands',
    'adapterMcpServers',
    'adapterLogin',
    'managedAdapters',
    'previewAdapter',
    'installAdapter',
    'enableAdapter',
    'disableAdapter',
    'reloadAdapter',
    'probeAdapter',
    'updateAdapterSettings',
    'uninstallAdapter',
    'adapterIntegrations',
    'installAdapterIntegrations',
  ],
  coordination: [
    'coordinationCatalog',
    'coordinationCatalogGet',
    'coordinationCatalogRecommend',
    'discoverCoordinationCatalog',
    'upsertCoordinationCatalog',
    'removeCoordinationCatalog',
    'coordinationRuns',
    'createCoordinationRun',
    'getCoordinationRun',
    'updateCoordinationRun',
    'closeCoordinationRun',
    'coordinationStateList',
    'coordinationStateGet',
    'coordinationStatePut',
    'coordinationStateDelete',
    'coordinationParticipants',
    'coordinationParticipant',
    'coordinationParticipantDiff',
    'coordinationRun',
    'cancelCoordinationParticipant',
    'integrateCoordinationParticipant',
    'coordinationMessages',
    'coordinationJournal',
    'appendCoordinationRecipeEvent',
    'replyCoordinationMessage',
    'sendCoordinationMessage',
    'coordinationRecipes',
    'coordinationRecipe',
    'upsertCoordinationRecipe',
    'removeCoordinationRecipe',
  ],
  system: ['health', 'info', 'bootstrap', 'fsDirs', 'fsMkdir', 'fsFiles'],
  attachments: ['uploadAttachment', 'deleteAttachment', 'attachmentUrl'],
};

function pickRole<T>(client: object, methods: readonly string[]): T {
  const slice: Record<string, unknown> = {};
  for (const method of methods) {
    const value: unknown = Reflect.get(client, method);
    if (typeof value === 'function') {
      slice[method] = value.bind(client);
    }
  }
  return Object.freeze(slice) as T;
}

/**
 * Build per-domain role ports containing only that domain's methods. The full
 * client is never exposed through any single slice; raw HTTP/SSE lives on
 * `sdk.api`. Returns undefined when the value is not a wire client.
 */
export function buildWireSlices(client: unknown): PluginWireClientSlices | undefined {
  if (typeof client !== 'object' || client === null) return undefined;
  if (
    typeof Reflect.get(client, 'sessions') !== 'function' ||
    typeof Reflect.get(client, 'workspaces') !== 'function' ||
    typeof Reflect.get(client, 'panes') !== 'function'
  ) {
    return undefined;
  }
  return Object.freeze<PluginWireClientSlices>({
    sessions: pickRole<PluginSessionPort>(client, ROLE_METHODS.sessions),
    workspaces: pickRole<PluginWorkspacePort>(client, ROLE_METHODS.workspaces),
    panes: pickRole<PluginPanePort>(client, ROLE_METHODS.panes),
    attention: pickRole<PluginAttentionPort>(client, ROLE_METHODS.attention),
    files: pickRole<PluginFilesPort>(client, ROLE_METHODS.files),
    git: pickRole<PluginGitPort>(client, ROLE_METHODS.git),
    adapters: pickRole<PluginAdapterPort>(client, ROLE_METHODS.adapters),
    coordination: pickRole<PluginCoordinationPort>(client, ROLE_METHODS.coordination),
    system: pickRole<PluginSystemPort>(client, ROLE_METHODS.system),
    attachments: pickRole<PluginAttachmentsPort>(client, ROLE_METHODS.attachments),
  });
}

/** Narrow custom recipe CRUD port picked from a WireClient/CoordinationApi shape. */
export function createRecipesPort(client: unknown): PluginRecipesPort | undefined {
  if (typeof client !== 'object' || client === null) return undefined;
  if (typeof Reflect.get(client, 'coordinationRecipes') !== 'function') return undefined;
  return pickRole<PluginRecipesPort>(client, [
    'coordinationRecipes',
    'coordinationRecipe',
    'upsertCoordinationRecipe',
    'removeCoordinationRecipe',
  ]);
}

/** Normalize the object-parameterized call plus legacy positional overload. */
export function createRawCallPort(call: unknown): PluginRawCall | undefined {
  if (typeof call !== 'function') return undefined;
  const invoke = async (
    first: ApiCallRequest | string,
    path?: string,
    body?: unknown,
    asText?: boolean,
  ): Promise<unknown> => {
    const request: ApiCallRequest =
      typeof first === 'string'
        ? {
            method: first as HttpMethod,
            path: path ?? '',
            ...(body !== undefined ? { body } : {}),
            ...(asText !== undefined ? { asText } : {}),
          }
        : first;
    return await invokeWireCall(call, request);
  };
  return invoke as PluginRawCall;
}

export function createEventsPort(
  eventsHub: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void } | undefined,
  track: (dispose: () => void) => () => void,
): { readonly subscribe: (listener: (item: StreamItem) => void) => () => void } | undefined {
  if (eventsHub === undefined) return undefined;
  return {
    subscribe: (listener) => track(eventsHub.subscribe(listener)),
  };
}

export function createApiPort(
  client: { readonly call?: unknown; readonly openSseStream?: unknown; readonly openBinaryStream?: unknown },
  track: (dispose: () => void) => () => void,
):
  | {
      readonly call: PluginRawCall;
      readonly openSseStream: <T>(opts: OpenSseStreamOptions<T>) => EventStream;
      openStream?: (path: string, opts?: { readonly signal?: AbortSignal | undefined }) => Promise<Response>;
    }
  | undefined {
  const call = createRawCallPort(client.call);
  const openSseStream = client.openSseStream;
  if (call === undefined || typeof openSseStream !== 'function') return undefined;
  const openBinaryStream = client.openBinaryStream;
  return {
    call,
    openSseStream: <T>(opts: OpenSseStreamOptions<T>): EventStream => {
      const stream = (openSseStream as (options: OpenSseStreamOptions<T>) => EventStream)(opts);
      track(() => stream.close());
      return stream;
    },
    ...(typeof openBinaryStream === 'function'
      ? {
          openStream: (path: string, opts?: { readonly signal?: AbortSignal | undefined }) =>
            (
              openBinaryStream as (
                p: string,
                o?: { readonly signal?: AbortSignal | undefined },
              ) => Promise<Response>
            )(path, opts),
        }
      : {}),
  };
}
