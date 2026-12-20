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
import { type CoordinationApi, createCoordinationApi } from './coordination.ts';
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

export type {
  CatalogCostTier,
  CatalogProfileDto,
  CoordCapsDto,
  CoordChannelSummaryDto,
  CoordIntegrateResultDto,
  CoordinationMatchInput,
  CoordinationParticipantDetail,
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
  UpsertCatalogProfileRequest,
} from './coordination.ts';
export type {
  AdapterApi,
  AttachmentsApi,
  AttentionApi,
  AuthApi,
  BootstrapResponse,
  ClientOptions,
  CoordinationApi,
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
    Omit<PluginsApi, 'bootstrap'> {
  /**
   * `SystemApi.bootstrap` and `PluginsApi.bootstrap` share one name on the
   * aggregate client, so the full client overloads by argument: no argument
   * fetches the boot snapshot (`GET /api/bootstrap`), plugin options fetch
   * the plugin bootstrap (`GET /api/plugins/bootstrap`).
   */
  bootstrap(): Promise<BootstrapResponse>;
  bootstrap(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
  readonly baseUrl: string;
  readonly call?: HttpTransport['call'];
  readonly openSseStream?: HttpTransport['openSseStream'];
  readonly openBinaryStream?: HttpTransport['openBinaryStream'];
}

/** Construct a full interface C browser client by composing domain API adapters. */
export function createClient(options: ClientOptions = {}): WireClient {
  const transport = createHttpTransport(options);
  const system = createSystemApi(transport);
  const plugins = createPluginsApi(transport);

  function bootstrap(): Promise<BootstrapResponse>;
  function bootstrap(opts?: { safeMode?: boolean }): Promise<PluginBootstrapResponse>;
  function bootstrap(opts?: { safeMode?: boolean }): Promise<BootstrapResponse | PluginBootstrapResponse> {
    return opts === undefined ? system.bootstrap() : plugins.bootstrap(opts);
  }

  return {
    baseUrl: transport.baseUrl,
    call: transport.call,
    openSseStream: transport.openSseStream,
    openBinaryStream: transport.openBinaryStream,
    ...createAuthApi(transport),
    ...system,
    ...createAdapterApi(transport),
    ...createCoordinationApi(transport),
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
    bootstrap,
  };
}
