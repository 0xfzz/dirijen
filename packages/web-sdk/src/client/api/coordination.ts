import type {
  CatalogCostTier,
  CatalogProfileDto,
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
  DiscoveredCatalogAdapterDto,
  UpsertCatalogProfileRequest,
} from '../../contracts/coordination.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

export type * from '../../contracts/coordination.ts';

export interface CoordinationApi {
  coordinationCatalog(opts?: {
    cwd?: string;
    onlyReady?: boolean;
    capability?: string;
    maxCostTier?: CatalogCostTier;
  }): Promise<{ entries: readonly CatalogProfileDto[] }>;
  coordinationCatalogGet(
    id: string,
    opts?: { cwd?: string },
  ): Promise<{ entry: CatalogProfileDto | null; profile: CatalogProfileDto | null }>;
  coordinationCatalogRecommend(
    match: CoordinationMatchInput & { cwd?: string },
  ): Promise<{ recommendations: readonly CatalogProfileDto[] }>;
  discoverCoordinationCatalog(): Promise<{ adapters: readonly DiscoveredCatalogAdapterDto[] }>;
  upsertCoordinationCatalog(
    id: string,
    body: UpsertCatalogProfileRequest,
  ): Promise<{ entry: CatalogProfileDto }>;
  removeCoordinationCatalog(
    id: string,
    opts?: { scope?: 'db' | 'user' | 'workspace'; cwd?: string },
  ): Promise<{ removed: boolean }>;
  coordinationRuns(opts?: {
    cwd?: string;
    kind?: string;
    state?: CoordRunState;
    limit?: number;
  }): Promise<{ runs: readonly CoordRunDto[] }>;
  createCoordinationRun(body: {
    cwd: string;
    kind?: string;
    title?: string;
    originSessionId?: string | null;
    deadlineAt?: number | null;
    meta?: Record<string, unknown>;
  }): Promise<{ run: CoordRunDto }>;
  getCoordinationRun(rootId: string): Promise<CoordinationRunSnapshot>;
  updateCoordinationRun(
    rootId: string,
    patch: {
      kind?: string;
      title?: string;
      state?: CoordRunState;
      deadlineAt?: number | null;
      meta?: Record<string, unknown>;
    },
  ): Promise<{ run: CoordRunDto }>;
  closeCoordinationRun(
    rootId: string,
    body: {
      state: 'completed' | 'failed' | 'cancelled';
      cancelActive?: boolean;
      reason?: string;
    },
  ): Promise<{ run: CoordRunDto }>;
  coordinationStateList(
    rootId: string,
    opts?: { prefix?: string; limit?: number },
  ): Promise<{ entries: readonly CoordStateEntryDto[] }>;
  coordinationStateGet(rootId: string, key: string): Promise<{ entry: CoordStateEntryDto | null }>;
  coordinationStatePut(
    rootId: string,
    key: string,
    body: { value: unknown; expectedVersion?: number; updatedBy?: string },
  ): Promise<{ entry: CoordStateEntryDto }>;
  coordinationStateDelete(
    rootId: string,
    key: string,
    opts?: { expectedVersion?: number; updatedBy?: string },
  ): Promise<{ deleted: boolean }>;
  coordinationParticipants(opts?: {
    rootId?: string;
    parentId?: string | null;
    role?: string;
    state?: string;
  }): Promise<{ participants: readonly CoordParticipantDto[] }>;
  coordinationParticipant(id: string): Promise<CoordinationParticipantDetail>;
  coordinationParticipantDiff(id: string, opts?: { stat?: boolean }): Promise<CoordWorkspaceDiffDto>;
  coordinationRun(sessionId: string): Promise<CoordinationRunSnapshot>;
  cancelCoordinationParticipant(
    id: string,
    body: { reason?: string; cascade?: boolean },
  ): Promise<{ participant: CoordParticipantDto | null }>;
  integrateCoordinationParticipant(
    id: string,
    body: {
      strategy: 'merge' | 'patch' | 'cherry-pick' | 'discard';
      keepConflict?: boolean;
      keepWorktree?: boolean;
      dryRun?: boolean;
    },
  ): Promise<CoordIntegrateResultDto>;
  coordinationMessages(opts?: {
    to?: string;
    rootId?: string;
    threadId?: string;
    status?: string;
    limit?: number;
  }): Promise<{ messages: readonly CoordMessageDto[] }>;
  coordinationJournal(opts?: {
    afterSeq?: number;
    beforeSeq?: number;
    rootId?: string;
    types?: string;
    subjectId?: string;
    limit?: number;
  }): Promise<{ headSeq: number; events: readonly CoordJournalEventDto[]; truncated: boolean }>;
  appendCoordinationRecipeEvent(
    rootId: string,
    body: { type: `recipe.${string}`; subjectId?: string; data?: Record<string, unknown> },
  ): Promise<{ event: CoordJournalEventDto }>;
  replyCoordinationMessage(
    id: string,
    body: { answer?: string; option?: string; detail?: string },
  ): Promise<{ message: CoordMessageDto }>;
  sendCoordinationMessage(body: {
    to: string;
    from?: string;
    fromSessionId?: string;
    rootId?: string;
    kind?: 'instruction' | 'question' | 'notice' | 'progress';
    body: string;
    threadId?: string;
    replyToId?: string;
    options?: readonly string[];
    meta?: Readonly<Record<string, unknown>>;
    idempotencyKey?: string;
    wake?: boolean;
    onBusy?: 'queue' | 'steer';
  }): Promise<{ message: CoordMessageDto }>;
}

export function createCoordinationApi(transport: HttpTransport): CoordinationApi {
  return {
    coordinationCatalog: (opts = {}) => transport.call('GET', `/api/coordination/catalog${query(opts)}`),
    coordinationCatalogGet: (id, opts = {}) =>
      transport.call('GET', `/api/coordination/catalog/${enc(id)}${query(opts)}`),
    coordinationCatalogRecommend: (match) =>
      transport.call('POST', '/api/coordination/catalog/recommend', match),
    discoverCoordinationCatalog: () => transport.call('GET', '/api/coordination/catalog?discover=1'),
    upsertCoordinationCatalog: (id, body) =>
      transport.call('PUT', `/api/coordination/catalog/${enc(id)}`, body),
    removeCoordinationCatalog: (id, opts = {}) =>
      transport.call('DELETE', `/api/coordination/catalog/${enc(id)}${query(opts)}`),
    coordinationRuns: (opts = {}) => transport.call('GET', `/api/coordination/runs${query(opts)}`),
    createCoordinationRun: (body) => transport.call('POST', '/api/coordination/runs', body),
    getCoordinationRun: (rootId) => transport.call('GET', `/api/coordination/runs/${enc(rootId)}`),
    updateCoordinationRun: (rootId, patch) =>
      transport.call('PATCH', `/api/coordination/runs/${enc(rootId)}`, patch),
    closeCoordinationRun: (rootId, body) =>
      transport.call('POST', `/api/coordination/runs/${enc(rootId)}/close`, body),
    coordinationStateList: (rootId, opts = {}) =>
      transport.call('GET', `/api/coordination/runs/${enc(rootId)}/state${query(opts)}`),
    coordinationStateGet: (rootId, key) =>
      transport.call('GET', `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`),
    coordinationStatePut: (rootId, key, body) =>
      transport.call('PUT', `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`, body),
    coordinationStateDelete: (rootId, key, opts = {}) =>
      transport.call('DELETE', `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}${query(opts)}`),
    coordinationParticipants: (opts = {}) =>
      transport.call(
        'GET',
        `/api/coordination/participants${query({
          ...(opts.rootId !== undefined ? { rootId: opts.rootId } : {}),
          ...(opts.parentId !== undefined
            ? { parentId: opts.parentId === null ? 'null' : opts.parentId }
            : {}),
          ...(opts.role !== undefined ? { role: opts.role } : {}),
          ...(opts.state !== undefined ? { state: opts.state } : {}),
        })}`,
      ),
    coordinationParticipant: (id) => transport.call('GET', `/api/coordination/participants/${enc(id)}`),
    coordinationParticipantDiff: (id, opts = {}) =>
      transport.call('GET', `/api/coordination/participants/${enc(id)}/diff${query(opts)}`),
    coordinationRun: (sessionId) => transport.call('GET', `/api/coordination/sessions/${enc(sessionId)}/run`),
    cancelCoordinationParticipant: (id, body) =>
      transport.call('POST', `/api/coordination/participants/${enc(id)}/cancel`, body),
    integrateCoordinationParticipant: (id, body) =>
      transport.call('POST', `/api/coordination/participants/${enc(id)}/integrate`, body),
    coordinationMessages: (opts = {}) => transport.call('GET', `/api/coordination/messages${query(opts)}`),
    coordinationJournal: (opts = {}) => transport.call('GET', `/api/coordination/journal${query(opts)}`),
    appendCoordinationRecipeEvent: (rootId, body) =>
      transport.call('POST', `/api/coordination/runs/${enc(rootId)}/events`, body),
    replyCoordinationMessage: (id, body) =>
      transport.call('POST', `/api/coordination/messages/${enc(id)}/reply`, body),
    sendCoordinationMessage: (body) => transport.call('POST', '/api/coordination/send', body),
  };
}
