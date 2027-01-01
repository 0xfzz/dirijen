import type { PluginBootstrapResponse } from '../../contracts/plugins.ts';
import {
  type ClientOptions,
  createHttpTransport,
  type EventStream,
  type HttpTransport,
  type OpenSseStreamOptions,
  WireError,
} from '../runtime/http-transport.ts';
import { type AdapterApi, createAdapterApi } from './adapters.ts';
import { type AttachmentsApi, createAttachmentsApi } from './attachments.ts';
import { type AttentionApi, createAttentionApi } from './attention.ts';
import { type AuthApi, createAuthApi } from './auth.ts';
import { type ApiCall, createWireCall, createWireCallWithHeaders } from './call.ts';
import { type CoordinationApi, createCoordinationApi } from './coordination.ts';
import { createDelegationApi, type DelegationApi } from './delegations.ts';
import {
  createEventsApi,
  type EventStreamHandlers,
  type EventStreamOptions,
  type EventsApi,
} from './events.ts';
import { createFilesApi, type FilesApi } from './files.ts';
import { createGitApi, type GitApi } from './git.ts';
import { createLogsApi, type LogStreamOptions, type LogsApi } from './logs.ts';
import { createPaneApi, type PaneApi } from './panes.ts';
import { createPluginsApi, type PluginsApi } from './plugins.ts';
import { createPolicyApi, type PolicyApi } from './policy.ts';
import { createSessionApi, type SessionApi } from './sessions.ts';
import { type BootstrapResponse, createSystemApi, type SystemApi } from './system.ts';
import { createWorkspaceApi, type WorkspaceApi } from './workspaces.ts';

export type { ApiCall, ApiCallRequest, ApiCallWithHeaders, HttpMethod } from './call.ts';
export { apiCall, composeCallPath } from './call.ts';
export type {
  CatalogCostTier,
  CatalogProfileDto,
  CoordCapsDto,
  CoordChannelSummaryDto,
  CoordIntegrateResultDto,
  CoordinationMatchInput,
  CoordinationParticipantDetail,
  CoordinationRecipeDto,
  CoordinationRecipeReferenceDto,
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordRunState,
  CoordStateEntryDto,
  CoordWorkspaceDiffDto,
  CoordWorkspaceDto,
  DiscoveredCatalogAdapterDto,
  RecipeScope,
  UpsertCatalogProfileRequest,
  UpsertCoordinationRecipeRequest,
} from './coordination.ts';
export type { PluginKvPort, PluginSettingsPort, PluginsApiWithBootstrap } from './plugins.ts';
export type {
  CreateSessionBody,
  MessagesQueryOptions,
  MessagesSnapshotResponse,
} from './sessions.ts';
export {
  MESSAGES_SEQ_HEADER,
  MESSAGES_TRUNCATED_HEADER,
  messagesQuery,
} from './sessions.ts';
export type {
  AdapterApi,
  AttachmentsApi,
  AttentionApi,
  AuthApi,
  BootstrapResponse,
  ClientOptions,
  CoordinationApi,
  DelegationApi,
  EventStream,
  EventStreamHandlers,
  EventStreamOptions,
  EventsApi,
  FilesApi,
  GitApi,
  HttpTransport,
  LogStreamOptions,
  LogsApi,
  OpenSseStreamOptions,
  PaneApi,
  PluginsApi,
  PolicyApi,
  SessionApi,
  SystemApi,
  WorkspaceApi,
};
export {
  createAdapterApi,
  createAttachmentsApi,
  createAttentionApi,
  createAuthApi,
  createCoordinationApi,
  createDelegationApi,
  createEventsApi,
  createFilesApi,
  createGitApi,
  createHttpTransport,
  createLogsApi,
  createPaneApi,
  createPluginsApi,
  createPolicyApi,
  createSessionApi,
  createSystemApi,
  createWireCall,
  createWireCallWithHeaders,
  createWorkspaceApi,
  WireError,
};

/**
 * Composed interface C client built from the domain API ports.
 *
 * Leaf hooks and UI components should depend on the narrow domain port
 * (e.g. `FilesApi`, `GitApi`, `AttentionApi`) or a `Pick<...>` slice rather
 * than requiring the entire `WireClient` surface.
 */
export interface WireClient
  extends AuthApi,
    Omit<SystemApi, 'bootstrap'>,
    AdapterApi,
    CoordinationApi,
    DelegationApi,
    WorkspaceApi,
    PaneApi,
    AttachmentsApi,
    SessionApi,
    FilesApi,
    GitApi,
    AttentionApi,
    PolicyApi,
    LogsApi,
    EventsApi,
    Omit<PluginsApi, 'bootstrap' | 'pluginBootstrap'> {
  /**
   * Backward-compatible alias for the system boot snapshot. Prefer
   * `systemBootstrap()`; plugin bootstrap lives on `pluginBootstrap(opts?)`.
   */
  bootstrap(): Promise<BootstrapResponse>;
  /** System boot snapshot (`GET /api/bootstrap`). Optional on hand-written fixtures; always present on `createClient`. */
  systemBootstrap?(): Promise<BootstrapResponse>;
  /** Plugin bootstrap endpoint; prefer this over the legacy `bootstrap` alias. */
  pluginBootstrap?(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
  readonly baseUrl: string;
  readonly call?: ApiCall;
  readonly openSseStream?: HttpTransport['openSseStream'];
  readonly openBinaryStream?: HttpTransport['openBinaryStream'];
}

/** Client returned by `createClient`: every transport port and unambiguous bootstrap alias is present. */
export interface CreatedWireClient extends WireClient {
  readonly call: ApiCall;
  systemBootstrap(): Promise<BootstrapResponse>;
  pluginBootstrap(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
}

/** Construct a full interface C browser client by composing domain API adapters. */
export function createClient(options: ClientOptions = {}): CreatedWireClient {
  const transport = createHttpTransport(options);
  const system = createSystemApi(transport);
  const plugins = createPluginsApi(transport);
  return {
    baseUrl: transport.baseUrl,
    call: createWireCall(transport),
    openSseStream: transport.openSseStream,
    openBinaryStream: transport.openBinaryStream,
    ...createAuthApi(transport),
    ...system,
    ...createAdapterApi(transport),
    ...createCoordinationApi(transport),
    ...createDelegationApi(transport),
    ...createWorkspaceApi(transport),
    ...createPaneApi(transport),
    ...createAttachmentsApi(transport),
    ...createSessionApi(transport),
    ...createFilesApi(transport),
    ...createGitApi(transport),
    ...createAttentionApi(transport),
    ...createPolicyApi(transport),
    ...createLogsApi(transport),
    ...createEventsApi(transport),
    ...plugins,
    bootstrap: system.bootstrap,
    systemBootstrap: system.bootstrap,
    pluginBootstrap: plugins.pluginBootstrap,
  };
}
