import type {
  CatalogCostTier,
  CatalogProfileDto,
  CatalogTierId,
  CoordIntegrateResultDto,
  CoordinationMatchInput,
  CoordinationParticipantDetail,
  CoordinationRecipeDto,
  CoordinationRunSnapshot,
  CoordJournalEventDto,
  CoordMessageDto,
  CoordParticipantDto,
  CoordRunDto,
  CoordRunState,
  CoordStateEntryDto,
  CoordWorkspaceDiffDto,
  DiscoveredCatalogAdapterDto,
  RecipeScope,
  UpsertCatalogProfileRequest,
  UpsertCoordinationRecipeRequest,
} from '../../contracts/coordination.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import {
  coordinationAdoptDecoder,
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
  coordinationRecipeDecoder,
  coordinationRecipeRemovedDecoder,
  coordinationRecipesDecoder,
  coordinationRecipeUpsertDecoder,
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
import { apiCall } from './call.ts';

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
    opts?: { scope?: CatalogTierId; cwd?: string },
  ): Promise<{ removed: boolean }>;
  coordinationRecipes(opts?: {
    cwd?: string;
    scope?: RecipeScope;
  }): Promise<{ recipes: readonly CoordinationRecipeDto[] }>;
  coordinationRecipe(id: string, opts?: { cwd?: string }): Promise<{ recipe: CoordinationRecipeDto | null }>;
  upsertCoordinationRecipe(
    id: string,
    body: UpsertCoordinationRecipeRequest,
  ): Promise<{ recipe: CoordinationRecipeDto }>;
  removeCoordinationRecipe(
    id: string,
    opts?: { scope?: RecipeScope; cwd?: string },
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
  /** Person-only: bind a run whose coordinating session is gone to `sessionId`. */
  adoptCoordinationRun(
    rootId: string,
    body: { sessionId: string },
  ): Promise<{ participant: CoordParticipantDto; run: CoordRunDto | null }>;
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
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/catalog',
        query: o,
        decode: coordinationCatalogDecoder,
      }),
    coordinationCatalogGet: (id, o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/catalog/${enc(id)}`,
        query: o,
        decode: coordinationCatalogGetDecoder,
      }),
    coordinationCatalogRecommend: (match) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/coordination/catalog/recommend',
        body: match,
        decode: coordinationRecommendDecoder,
      }),
    discoverCoordinationCatalog: () =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/catalog',
        query: { discover: '1' },
        decode: coordinationDiscoverDecoder,
      }),
    upsertCoordinationCatalog: (id, body) =>
      apiCall(transport, {
        method: 'PUT',
        path: `/api/coordination/catalog/${enc(id)}`,
        body,
        decode: coordinationEntryDecoder,
      }),
    removeCoordinationCatalog: (id, o = {}) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/coordination/catalog/${enc(id)}`,
        query: o,
        decode: coordinationRemovedDecoder,
      }),
    coordinationRecipes: (o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/recipes',
        query: o,
        decode: coordinationRecipesDecoder,
      }),
    coordinationRecipe: (id, o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/recipes/${enc(id)}`,
        query: o,
        decode: coordinationRecipeDecoder,
      }),
    upsertCoordinationRecipe: (id, body) =>
      apiCall(transport, {
        method: 'PUT',
        path: `/api/coordination/recipes/${enc(id)}`,
        body,
        decode: coordinationRecipeUpsertDecoder,
      }),
    removeCoordinationRecipe: (id, o = {}) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/coordination/recipes/${enc(id)}`,
        query: o,
        decode: coordinationRecipeRemovedDecoder,
      }),
    coordinationRuns: (o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/runs',
        query: o,
        decode: coordinationRunsDecoder,
      }),
    createCoordinationRun: (body) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/coordination/runs',
        body,
        decode: coordinationRunDecoder,
      }),
    getCoordinationRun: (rootId) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/runs/${enc(rootId)}`,
        decode: coordinationSnapshotDecoder,
      }),
    updateCoordinationRun: (rootId, patch) =>
      apiCall(transport, {
        method: 'PATCH',
        path: `/api/coordination/runs/${enc(rootId)}`,
        body: patch,
        decode: coordinationRunDecoder,
      }),
    closeCoordinationRun: (rootId, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/coordination/runs/${enc(rootId)}/close`,
        body,
        decode: coordinationRunDecoder,
      }),
    adoptCoordinationRun: (rootId, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/coordination/runs/${enc(rootId)}/adopt`,
        body,
        decode: coordinationAdoptDecoder,
      }),
    coordinationStateList: (rootId, o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/runs/${enc(rootId)}/state`,
        query: o,
        decode: coordinationStateListDecoder,
      }),
    coordinationStateGet: (rootId, key) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`,
        decode: coordinationStateGetDecoder,
      }),
    coordinationStatePut: (rootId, key, body) =>
      apiCall(transport, {
        method: 'PUT',
        path: `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`,
        body,
        decode: coordinationStatePutDecoder,
      }),
    coordinationStateDelete: (rootId, key, o = {}) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/coordination/runs/${enc(rootId)}/state/${enc(key)}`,
        query: o,
        decode: coordinationDeletedDecoder,
      }),
    coordinationParticipants: (o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/participants',
        query: {
          ...(o.rootId !== undefined ? { rootId: o.rootId } : {}),
          ...(o.parentId !== undefined ? { parentId: o.parentId === null ? 'null' : o.parentId } : {}),
          ...(o.role !== undefined ? { role: o.role } : {}),
          ...(o.state !== undefined ? { state: o.state } : {}),
        },
        decode: coordinationParticipantsDecoder,
      }),
    coordinationParticipant: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/participants/${enc(id)}`,
        decode: coordinationParticipantDetailDecoder,
      }),
    coordinationParticipantDiff: (id, o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/participants/${enc(id)}/diff`,
        query: o,
        decode: coordinationWorkspaceDiffDecoder,
      }),
    coordinationRun: (sessionId) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/coordination/sessions/${enc(sessionId)}/run`,
        decode: coordinationSnapshotDecoder,
      }),
    cancelCoordinationParticipant: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/coordination/participants/${enc(id)}/cancel`,
        body,
        decode: coordinationParticipantCancelDecoder,
      }),
    integrateCoordinationParticipant: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/coordination/participants/${enc(id)}/integrate`,
        body,
        decode: coordinationIntegrateDecoder,
      }),
    coordinationMessages: (o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/messages',
        query: o,
        decode: coordinationMessagesDecoder,
      }),
    coordinationJournal: (o = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/coordination/journal',
        query: o,
        decode: coordinationJournalDecoder,
      }),
    appendCoordinationRecipeEvent: (rootId, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/coordination/runs/${enc(rootId)}/events`,
        body,
        decode: coordinationJournalEventDecoder,
      }),
    replyCoordinationMessage: (id, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/coordination/messages/${enc(id)}/reply`,
        body,
        decode: coordinationMessageDecoder,
      }),
    sendCoordinationMessage: (body) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/coordination/send',
        body,
        decode: coordinationMessageDecoder,
      }),
  };
}
