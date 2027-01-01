/**
 * Declarative broker method registry and request dispatch.
 */
import { errorMessage, isRecord } from '@dirijen/protocol';
import { isDescendant } from '../authority-descendant.ts';
import { agentPayer } from '../budget/service.ts';
import { DEFAULT_CATALOG_TIER_REGISTRY } from '../catalog/tiers.ts';
import { COORD_ASK_EVENT_TYPES, DEFAULT_EVENT_TYPE_REGISTRY } from '../events.ts';
import { COORDINATION_PORT_VERSION } from '../port/contract.ts';
import { type CatalogMatchInput, CoordError, isCatalogAuthor, type ParticipantId } from '../types.ts';
import { parseCostTierValue } from '../validation/index.ts';
import {
  journalRootId,
  observeReturnedEvents,
  paramBoolean,
  paramNumber,
  paramRecord,
  paramString,
  paramStringArray,
  parseCapsParam,
  parseCostTierParam,
  parseRunStateParam,
  parseScopesParam,
  resolvedRootId,
} from './params.ts';
import { assertReadableRun, runReadGate } from './run-access.ts';
import type { CoordMethodDef } from './types.ts';

export const COORD_CORE_METHODS: Readonly<Record<string, CoordMethodDef>> = {
  ping: {
    scope: null,
    async handle(_params, _claims, ctx) {
      return { pong: true, now: ctx.now() };
    },
  },

  'events.read': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const afterSeq = paramNumber(params, 'afterSeq');
      const types = paramStringArray(params, 'types');
      const subjectId = paramString(params, 'subjectId');
      const rootId = journalRootId(params, claims, ctx.service);
      const limit = paramNumber(params, 'limit');
      const result = await ctx.service.journal.read({
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(rootId !== undefined ? { rootId } : {}),
        ...(types !== undefined ? { types } : {}),
        ...(subjectId !== undefined ? { subjectId } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      observeReturnedEvents(ctx.service, claims, result.events);
      return result;
    },
  },

  'events.append': {
    scope: 'report',
    async handle(params, claims, ctx) {
      const type = paramString(params, 'type', { required: true });
      const eventTypes = ctx.service.eventTypes ?? DEFAULT_EVENT_TYPE_REGISTRY;
      if (!eventTypes.isNamespacedEventType(type) || eventTypes.isCoreEventType(type)) {
        throw new CoordError(
          'UNAUTHORISED',
          `only registered namespace event types may be emitted via broker (got '${type}')`,
        );
      }
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const subjectId = paramString(params, 'subjectId') ?? claims.subjectId;
      const data = paramRecord(params, 'data') ?? {};
      return ctx.service.journal.append({
        type,
        rootId,
        subjectId,
        data,
      });
    },
  },

  'runs.create': {
    scope: 'spawn',
    async handle(params, claims, ctx) {
      if (claims.kind !== 'coordinator') {
        throw new CoordError('UNAUTHORISED', 'only coordinators can create new runs');
      }
      const cwd = paramString(params, 'cwd', { required: true });
      const id = paramString(params, 'id') as ParticipantId | undefined;
      const originSessionId = paramString(params, 'originSessionId');
      const kind = paramString(params, 'kind');
      const title = paramString(params, 'title');
      const meta = paramRecord(params, 'meta');
      const deadlineAt = paramNumber(params, 'deadlineAt');
      // An agent's new run is paid for by the run it came from; a person's is not.
      const payer = agentPayer(ctx.service.budgets, claims);
      const existed = id !== undefined && ctx.service.store.getRun(id) !== null;
      // Re-creating an id returns its record, so it reads that run.
      if (existed) assertReadableRun(ctx.service, claims, id);
      const creator = isCatalogAuthor(claims.scopes)
        ? null
        : (ctx.service.store.getParticipant(claims.subjectId)?.sessionId ?? null);
      const run = await ctx.service.runs.create({
        ...(id !== undefined ? { id } : {}),
        ...(originSessionId !== undefined ? { originSessionId } : {}),
        ...(creator !== null ? { creatorSessionId: creator } : {}),
        cwd,
        ...(kind !== undefined ? { kind } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(meta !== undefined ? { meta } : {}),
        ...(deadlineAt !== undefined ? { deadlineAt } : {}),
      });
      if (payer !== undefined && !existed) ctx.service.budgets.billTo(run.id, payer);
      return run;
    },
  },

  'runs.get': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const id = (paramString(params, 'id') ?? claims.rootId) as ParticipantId;
      if (claims.kind !== 'coordinator' && id !== claims.rootId) {
        throw new CoordError('UNAUTHORISED', 'cannot read run outside your root');
      }
      assertReadableRun(ctx.service, claims, id);
      const run = await ctx.service.runs.get(id);
      return run === null ? null : { ...run, budget: ctx.service.budgets.status(id) };
    },
  },

  'runs.list': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      if (claims.kind !== 'coordinator') {
        const selfRun = await ctx.service.runs.get(claims.rootId);
        return selfRun ? [selfRun] : [];
      }
      const cwd = paramString(params, 'cwd');
      const kind = paramString(params, 'kind');
      const state = parseRunStateParam(params, 'state');
      const limit = paramNumber(params, 'limit');
      const runs = await ctx.service.runs.list({
        ...(cwd !== undefined ? { cwd } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(state !== undefined ? { state } : {}),
      });
      // Limit after filtering, or other chats' newer runs would use the page up.
      const readable = runs.filter(runReadGate(ctx.service, claims));
      return limit === undefined ? readable : readable.slice(0, Math.max(1, Math.floor(limit)));
    },
  },

  'runs.update': {
    scope: 'spawn',
    async handle(params, claims, ctx) {
      const id = (paramString(params, 'id') ?? claims.rootId) as ParticipantId;
      if (claims.kind !== 'coordinator' && id !== claims.rootId) {
        throw new CoordError('UNAUTHORISED', 'cannot update run outside your root');
      }
      const kind = paramString(params, 'kind');
      const title = paramString(params, 'title');
      const state = parseRunStateParam(params, 'state');
      const meta = paramRecord(params, 'meta');
      const deadlineAt = paramNumber(params, 'deadlineAt');
      return ctx.service.runs.update(id, {
        ...(kind !== undefined ? { kind } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(state !== undefined ? { state } : {}),
        ...(meta !== undefined ? { meta } : {}),
        ...(deadlineAt !== undefined ? { deadlineAt } : {}),
      });
    },
  },

  'runs.close': {
    scope: 'spawn',
    async handle(params, claims, ctx) {
      const id = (paramString(params, 'id') ?? claims.rootId) as ParticipantId;
      if (claims.kind !== 'coordinator' && id !== claims.rootId) {
        throw new CoordError('UNAUTHORISED', 'cannot close run outside your root');
      }
      const stateRaw = paramString(params, 'state');
      const state =
        stateRaw === 'failed' || stateRaw === 'cancelled' || stateRaw === 'completed'
          ? stateRaw
          : 'completed';
      return ctx.service.runs.close(id, state);
    },
  },

  'coord.hello': {
    scope: null,
    async handle(_params, _claims, ctx) {
      return { portVersion: COORDINATION_PORT_VERSION, methods: ctx.service.methods.names() };
    },
  },

  wait: {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const afterSeq = paramNumber(params, 'afterSeq') ?? 0;
      const types = paramStringArray(params, 'types');
      const subjectId = paramString(params, 'subjectId');
      const subjectIds = paramStringArray(params, 'subjectIds');
      const rootId = journalRootId(params, claims, ctx.service);
      const rawMode = params['mode'];
      let mode: 'any' | 'all' | { readonly quorum: number } | undefined;
      if (rawMode === 'any' || rawMode === 'all') {
        mode = rawMode;
      } else if (typeof rawMode === 'string' && rawMode.startsWith('quorum:')) {
        const q = Number(rawMode.slice('quorum:'.length));
        if (!Number.isInteger(q) || q <= 0) {
          throw new CoordError('INVALID_STATE', "wait mode 'quorum:N' requires a positive integer N");
        }
        mode = { quorum: q };
      } else if (isRecord(rawMode) && typeof rawMode['quorum'] === 'number') {
        const q = rawMode['quorum'];
        if (!Number.isInteger(q) || q <= 0) {
          throw new CoordError('INVALID_STATE', 'wait quorum must be a positive integer');
        }
        mode = { quorum: q };
      }
      const timeoutMs = paramNumber(params, 'timeoutMs');
      const result = await ctx.service.journal.wait({
        afterSeq,
        ...(rootId !== undefined ? { rootId } : {}),
        ...(types !== undefined ? { types } : {}),
        ...(subjectId !== undefined ? { subjectId } : {}),
        ...(subjectIds !== undefined ? { subjectIds } : {}),
        ...(mode !== undefined ? { mode } : {}),
        interruptTypes: COORD_ASK_EVENT_TYPES,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      });
      observeReturnedEvents(ctx.service, claims, result.events);
      return result;
    },
  },

  'catalog.list': {
    scope: 'journal-read',
    async handle(params, _claims, ctx) {
      const cwd = paramString(params, 'cwd');
      const onlyReady = paramBoolean(params, 'onlyReady');
      const capability = paramString(params, 'capability');
      const maxCostTier = parseCostTierParam(params, 'maxCostTier');
      return ctx.service.catalog.list({
        ...(cwd !== undefined ? { cwd } : {}),
        ...(onlyReady !== undefined ? { onlyReady } : {}),
        ...(capability !== undefined ? { capability } : {}),
        ...(maxCostTier !== undefined ? { maxCostTier } : {}),
      });
    },
  },

  'catalog.get': {
    scope: 'journal-read',
    async handle(params, _claims, ctx) {
      const id = paramString(params, 'id', { required: true });
      const cwd = paramString(params, 'cwd');
      return ctx.service.catalog.get(id, cwd !== undefined ? { cwd } : undefined);
    },
  },

  'catalog.recommend': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      if (claims.kind === 'coordinator' && !isCatalogAuthor(claims.scopes)) {
        throw new CoordError(
          'UNAUTHORISED',
          'coordinator cannot choose a catalog profile itself; ask the person to fill the agent catalog and explicitly mention a ready profile',
          'Fill the agent catalog in Settings → Agent Catalog with a ready profile, then mention it with @spawn:<profileId>.',
        );
      }
      const capabilities = paramStringArray(params, 'capabilities') ?? [];
      const maxCostTier = parseCostTierParam(params, 'maxCostTier');
      const preferredCostTier = parseCostTierParam(params, 'preferredCostTier');
      const adapterId = paramString(params, 'adapterId');
      const excludeProfiles = paramStringArray(params, 'excludeProfiles');
      const cwd = paramString(params, 'cwd');
      const match: CatalogMatchInput = {
        capabilities,
        ...(maxCostTier !== undefined ? { maxCostTier } : {}),
        ...(preferredCostTier !== undefined ? { preferredCostTier } : {}),
        ...(adapterId !== undefined ? { adapterId } : {}),
        ...(excludeProfiles !== undefined ? { excludeProfiles } : {}),
      };
      return ctx.service.catalog.recommend(match, cwd !== undefined ? { cwd } : undefined);
    },
  },

  'catalog.discover': {
    scope: 'journal-read',
    async handle(_params, claims, ctx) {
      if (claims.kind === 'coordinator' && !isCatalogAuthor(claims.scopes)) {
        throw new CoordError(
          'UNAUTHORISED',
          'coordinator cannot discover models or choose a catalog entry itself; ask the person to fill the agent catalog',
          'Fill the agent catalog in Settings → Agent Catalog with a ready profile, then mention it with @spawn:<profileId>.',
        );
      }
      return ctx.service.catalog.discoverAdapterModels();
    },
  },

  'catalog.set': {
    scope: 'catalog-write',
    async handle(params, _claims, ctx) {
      const id = paramString(params, 'id', { required: true });
      const adapterId = paramString(params, 'adapterId', { required: true });
      const goodFor = paramString(params, 'goodFor', { required: true });
      const rawModel = params['model'];
      const model = rawModel === null || rawModel === 'none' ? null : (paramString(params, 'model') ?? null);
      const title = paramString(params, 'title') ?? id;
      const costTier = parseCostTierParam(params, 'costTier') ?? 'standard';
      const capabilities = paramStringArray(params, 'capabilities') ?? [];
      const avoidFor = paramString(params, 'avoidFor');
      const effort = paramString(params, 'effort');
      const permissionMode = paramString(params, 'permissionMode');
      const priority = paramNumber(params, 'priority') ?? 0;
      const enabled = paramBoolean(params, 'enabled') ?? true;
      const scopeRaw = paramString(params, 'scope') ?? 'db';
      const catalogTiers =
        ctx.service.catalogTiers ?? ctx.service.catalog?.tiers ?? DEFAULT_CATALOG_TIER_REGISTRY;
      if (!catalogTiers.has(scopeRaw)) {
        throw new CoordError('INVALID_STATE', `unknown catalog scope '${scopeRaw}'`);
      }
      const scope = scopeRaw;
      const cwd = paramString(params, 'cwd');

      return ctx.service.catalog.upsert(
        {
          id,
          title,
          adapterId,
          model,
          costTier,
          capabilities,
          goodFor,
          ...(avoidFor !== undefined ? { avoidFor } : {}),
          ...(effort !== undefined ? { effort } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          priority,
          enabled,
        },
        { scope, ...(cwd !== undefined ? { cwd } : {}) },
      );
    },
  },

  'catalog.remove': {
    scope: 'catalog-write',
    async handle(params, _claims, ctx) {
      const id = paramString(params, 'id', { required: true });
      const scopeRaw = paramString(params, 'scope') ?? 'db';
      const catalogTiers =
        ctx.service.catalogTiers ?? ctx.service.catalog?.tiers ?? DEFAULT_CATALOG_TIER_REGISTRY;
      if (!catalogTiers.has(scopeRaw)) {
        throw new CoordError('INVALID_STATE', `unknown catalog scope '${scopeRaw}'`);
      }
      const scope = scopeRaw;
      const cwd = paramString(params, 'cwd');
      return {
        removed: await ctx.service.catalog.remove(id, {
          scope,
          ...(cwd !== undefined ? { cwd } : {}),
        }),
      };
    },
  },

  'participants.spawn': {
    scope: 'spawn',
    async handle(params, claims, ctx) {
      const cwd = paramString(params, 'cwd', { required: true });
      const role = paramString(params, 'role', { required: true });
      const deferPrompt = paramBoolean(params, 'deferPrompt') === true;
      const brief = deferPrompt
        ? (paramString(params, 'brief') ?? '')
        : paramString(params, 'brief', { required: true });
      const profileId = paramString(params, 'profileId');
      const matchRecord = paramRecord(params, 'match');
      const adapterId = paramString(params, 'adapterId');
      const rawModel = params['model'];
      const model = rawModel === null ? null : paramString(params, 'model');
      const maxCostTier = parseCostTierParam(params, 'maxCostTier');
      const name = paramString(params, 'name');
      let rootId = paramString(params, 'rootId') as ParticipantId | undefined;
      let parentId = paramString(params, 'parentId') as ParticipantId | undefined;
      if (claims.kind !== 'coordinator') {
        if (rootId !== undefined && rootId !== claims.rootId) {
          throw new CoordError('UNAUTHORISED', 'non-coordinator cannot spawn into another root');
        }
        if (
          parentId !== undefined &&
          parentId !== claims.subjectId &&
          !isDescendant(ctx.service.store, claims.subjectId, parentId)
        ) {
          throw new CoordError('UNAUTHORISED', 'non-coordinator cannot spoof parentId');
        }
        rootId = claims.rootId;
        parentId = parentId ?? claims.subjectId;
      }
      const parentSessionId = paramString(params, 'parentSessionId');
      if (parentId === undefined && parentSessionId !== undefined && claims.kind === 'coordinator') {
        try {
          const existingParent = ctx.service.store.getParticipantBySessionId(parentSessionId);
          const attachedParent =
            existingParent !== null
              ? existingParent
              : await ctx.service.participants.ensureOriginRun({
                  sessionId: parentSessionId,
                  cwd,
                  allowWorkingSession: true,
                });
          parentId = attachedParent.id;
          rootId = attachedParent.rootId;
        } catch (error) {
          // Surface attach failures instead of silently degrading to a virtual
          // root with no parent-wake path.
          throw new CoordError(
            'INVALID_STATE',
            `could not attach spawning parent session '${parentSessionId}': ${errorMessage(error)}`,
          );
        }
      }
      const effort = paramString(params, 'effort');
      const permissionMode = paramString(params, 'permissionMode');
      const wsMode = paramString(params, 'workspaceMode');
      const workspaceMode = wsMode === 'isolated' || wsMode === 'readonly' ? wsMode : 'shared';
      const includeDirty = paramBoolean(params, 'includeDirty');
      const baseRef = paramString(params, 'baseRef');
      const fromParticipantRaw = paramString(params, 'fromParticipantId');
      let fromParticipantId: ParticipantId | undefined;
      if (fromParticipantRaw !== undefined) {
        const src = await ctx.service.participants.resolve(fromParticipantRaw, rootId ?? claims.rootId);
        if (src === null) {
          throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${fromParticipantRaw}'`);
        }
        fromParticipantId = src.id;
      }
      const dependsOnRaw = paramStringArray(params, 'dependsOn');
      let dependsOn: ParticipantId[] | undefined;
      if (dependsOnRaw !== undefined && dependsOnRaw.length > 0) {
        dependsOn = [];
        for (const depRef of dependsOnRaw) {
          const dep = await ctx.service.participants.resolve(depRef, rootId ?? claims.rootId);
          if (dep === null) {
            throw new CoordError('PARTICIPANT_NOT_FOUND', `no dependency participant '${depRef}'`);
          }
          dependsOn.push(dep.id);
        }
      }
      const onDepFailureRaw = paramString(params, 'onDepFailure');
      const onDepFailure =
        onDepFailureRaw === 'cancel' || onDepFailureRaw === 'run_anyway' || onDepFailureRaw === 'fail'
          ? onDepFailureRaw
          : undefined;
      const inspectRaw = paramStringArray(params, 'inspectParticipantIds');
      let inspectParticipantIds: ParticipantId[] | undefined;
      if (inspectRaw !== undefined && inspectRaw.length > 0) {
        inspectParticipantIds = [];
        for (const ref of inspectRaw) {
          const target = await ctx.service.participants.resolve(ref, rootId ?? claims.rootId);
          if (target === null) {
            throw new CoordError('PARTICIPANT_NOT_FOUND', `no inspect target '${ref}'`);
          }
          inspectParticipantIds.push(target.id);
        }
      }
      const scopes = parseScopesParam(params, 'scopes');
      const capsRecord = parseCapsParam(params, 'caps');
      const autoSettleRaw = paramString(params, 'autoSettle');
      const autoSettle = autoSettleRaw === 'explicit_only' ? 'explicit_only' : 'on_turn_end';
      const wakeParentOnEvent = paramBoolean(params, 'wakeParentOnEvent');
      const idempotencyKey = paramString(params, 'idempotencyKey');
      const meta = paramRecord(params, 'meta');

      let match: CatalogMatchInput | undefined;
      if (matchRecord !== undefined) {
        const caps = Array.isArray(matchRecord['capabilities'])
          ? matchRecord['capabilities'].filter((c): c is string => typeof c === 'string')
          : [];
        const excludeProfiles = Array.isArray(matchRecord['excludeProfiles'])
          ? matchRecord['excludeProfiles'].filter((c): c is string => typeof c === 'string')
          : undefined;
        const matchMaxCostTier = parseCostTierValue(matchRecord['maxCostTier'], 'match.maxCostTier');
        const matchPreferredCostTier = parseCostTierValue(
          matchRecord['preferredCostTier'],
          'match.preferredCostTier',
        );
        match = {
          capabilities: caps,
          ...(matchMaxCostTier !== undefined ? { maxCostTier: matchMaxCostTier } : {}),
          ...(matchPreferredCostTier !== undefined ? { preferredCostTier: matchPreferredCostTier } : {}),
          ...(typeof matchRecord['adapterId'] === 'string' ? { adapterId: matchRecord['adapterId'] } : {}),
          ...(excludeProfiles !== undefined && excludeProfiles.length > 0 ? { excludeProfiles } : {}),
        };
      }

      return ctx.service.participants.spawn(
        {
          ...(profileId !== undefined ? { profileId } : {}),
          ...(match !== undefined ? { match } : {}),
          ...(adapterId !== undefined ? { adapterId } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(maxCostTier !== undefined ? { maxCostTier } : {}),
          cwd,
          role,
          ...(name !== undefined ? { name } : {}),
          brief,
          ...(deferPrompt ? { deferPrompt: true } : {}),
          ...(rootId !== undefined ? { rootId } : {}),
          ...(parentId !== undefined ? { parentId } : {}),
          ...(effort !== undefined ? { effort } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          workspaceMode,
          ...(includeDirty !== undefined ? { includeDirty } : {}),
          ...(baseRef !== undefined ? { baseRef } : {}),
          ...(fromParticipantId !== undefined ? { fromParticipantId } : {}),
          ...(dependsOn !== undefined ? { dependsOn } : {}),
          ...(onDepFailure !== undefined ? { onDepFailure } : {}),
          ...(inspectParticipantIds !== undefined ? { inspectParticipantIds } : {}),
          ...(scopes !== undefined ? { scopes } : {}),
          ...(capsRecord !== undefined ? { caps: capsRecord } : {}),
          autoSettle,
          ...(wakeParentOnEvent !== undefined ? { wakeParentOnEvent } : {}),
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          ...(meta !== undefined ? { meta } : {}),
        },
        claims,
      );
    },
  },
};
