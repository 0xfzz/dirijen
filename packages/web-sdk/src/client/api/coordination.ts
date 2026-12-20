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
import {
  coordinationCatalogDecoder,
  coordinationCatalogGetDecoder,
  coordinationDeletedDecoder,
  coordinationDiscoverDecoder,
  coordinationEntryDecoder,
  coordinationIntegrateDecoder,
  coordinationJournalDecoder,
  coordinationJournalEventDecoder,
  coordinationMessageDecoder,
  coordinationMessagesDecoder,
  coordinationParticipantCancelDecoder,
  coordinationParticipantDetailDecoder,
  coordinationParticipantsDecoder,
  coordinationRecommendDecoder,
  coordinationRemovedDecoder,
  coordinationRunDecoder,
  coordinationRunsDecoder,
  coordinationSnapshotDecoder,
  coordinationStateGetDecoder,
  coordinationStateListDecoder,
  coordinationStatePutDecoder,
  coordinationWorkspaceDiffDecoder,
} from '../runtime/wire-feature-schemas.ts';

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
    coordinationCatalog: (o = {}) =>
      transport.call('GET', `/api/coordination/catalog${query(o)}`, undefined, undefined, {
        decode: coordinationCatalogDecoder,
      }),
    coordinationCatalogGet: (id, o = {}) =>
      transport.call('GET', `/api/coordination/catalog/${enc(id)}${query(o)}`, undefined, undefined, {
        decode: coordinationCatalogGetDecoder,
      }),
    coordinationCatalogRecommend: (match) =>
      transport.call('POST', '/api/coordination/catalog/recommend', match, undefined, {
        decode: coordinationRecommendDecoder,
      }),
    discoverCoordinationCatalog: () =>
      transport.call('GET', '/api/coordination/catalog?discover=1', undefined, undefined, {
        decode: coordinationDiscoverDecoder,
      }),
    upsertCoordinationCatalog: (id, body) =>
      transport.call('PUT', `/api/coordination/catalog/${enc(id)}`, body, undefined, {
        decode: coordinationEntryDecoder,
      }),
    removeCoordinationCatalog: (id, o = {}) =>
      transport.call('DELETE', `/api/coordination/catalog/${enc(id)}${query(o)}`, undefined, undefined, {
        decode: coordinationRemovedDecoder,
      }),
    coordinationRuns: (o = {}) =>
      transport.call('GET', `/api/coordination/runs${query(o)}`, undefined, undefined, {
        decode: coordinationRunsDecoder,
      }),
    createCoordinationRun: (body) =>
      transport.call('POST', '/api/coordination/runs', body, undefined, {
        decode: coordinationRunDecoder,
      }),
    getCoordinationRun: (rootId) =>
      transport.call('GET', `/api/coordination/runs/${enc(rootId)}`, undefined, undefined, {
        decode: coordinationSnapshotDecoder,
      }),
    updateCoordinationRun: (rootId, patch) =>
      transport.call('PATCH', `/api/coordination/runs/${enc(rootId)}`, patch, undefined, {
        decode: coordinationRunDecoder,
      }),
    closeCoordinationRun: (rootId, body) =>
      transport.call('POST', `/api/coordination/runs/${enc(rootId)}/close`, body, undefined, {
        decode: coordinationRunDecoder,
      }),
    coordinationStateList: (rootId, o = {}) =>
      transport.call('GET', `/api/coordination/runs/${enc(rootId)}/state${query(o)}`, undefined, undefined, {
        decode: coordinationStateListDecoder,
      }),
    coordinationStateGet: (rootId, key) =>
      transport.call('GET', `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`, undefined, undefined, {
        decode: coordinationStateGetDecoder,
      }),
    coordinationStatePut: (rootId, key, body) =>
      transport.call('PUT', `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`, body, undefined, {
        decode: coordinationStatePutDecoder,
      }),
    coordinationStateDelete: (rootId, key, o = {}) =>
      transport.call(
        'DELETE',
        `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}${query(o)}`,
        undefined,
        undefined,
        { decode: coordinationDeletedDecoder },
      ),
    coordinationParticipants: (o = {}) =>
      transport.call(
        'GET',
        `/api/coordination/participants${query({
          ...(o.rootId !== undefined ? { rootId: o.rootId } : {}),
          ...(o.parentId !== undefined ? { parentId: o.parentId === null ? 'null' : o.parentId } : {}),
          ...(o.role !== undefined ? { role: o.role } : {}),
          ...(o.state !== undefined ? { state: o.state } : {}),
        })}`,
        undefined,
        undefined,
        { decode: coordinationParticipantsDecoder },
      ),
    coordinationParticipant: (id) =>
      transport.call('GET', `/api/coordination/participants/${enc(id)}`, undefined, undefined, {
        decode: coordinationParticipantDetailDecoder,
      }),
    coordinationParticipantDiff: (id, o = {}) =>
      transport.call(
        'GET',
        `/api/coordination/participants/${enc(id)}/diff${query(o)}`,
        undefined,
        undefined,
        { decode: coordinationWorkspaceDiffDecoder },
      ),
    coordinationRun: (sessionId) =>
      transport.call('GET', `/api/coordination/sessions/${enc(sessionId)}/run`, undefined, undefined, {
        decode: coordinationSnapshotDecoder,
      }),
    cancelCoordinationParticipant: (id, body) =>
      transport.call('POST', `/api/coordination/participants/${enc(id)}/cancel`, body, undefined, {
        decode: coordinationParticipantCancelDecoder,
      }),
    integrateCoordinationParticipant: (id, body) =>
      transport.call('POST', `/api/coordination/participants/${enc(id)}/integrate`, body, undefined, {
        decode: coordinationIntegrateDecoder,
      }),
    coordinationMessages: (o = {}) =>
      transport.call('GET', `/api/coordination/messages${query(o)}`, undefined, undefined, {
        decode: coordinationMessagesDecoder,
      }),
    coordinationJournal: (o = {}) =>
      transport.call('GET', `/api/coordination/journal${query(o)}`, undefined, undefined, {
        decode: coordinationJournalDecoder,
      }),
    appendCoordinationRecipeEvent: (rootId, body) =>
      transport.call('POST', `/api/coordination/runs/${enc(rootId)}/events`, body, undefined, {
        decode: coordinationJournalEventDecoder,
      }),
    replyCoordinationMessage: (id, body) =>
      transport.call('POST', `/api/coordination/messages/${enc(id)}/reply`, body, undefined, {
        decode: coordinationMessageDecoder,
      }),
    sendCoordinationMessage: (body) =>
      transport.call('POST', '/api/coordination/send', body, undefined, {
        decode: coordinationMessageDecoder,
      }),
  };
}
