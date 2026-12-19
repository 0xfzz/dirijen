/**
 * P4 — Broker & Transport.
 *
 * One NDJSON-over-local-socket RPC surface over the primitive services. Every
 * method is a declarative registry entry with an authorization scope; the
 * broker adds transport framing, token verification, and scope checks, leaving
 * domain semantics in P1–P9.
 */

import { chmodSync, unlinkSync } from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { Cause, Duration, Effect, Exit, Option } from 'effect';
import { isDescendant } from './authority.ts';
import {
  type BrokerClientFailure,
  BrokerConnectError,
  BrokerProtocolError,
  BrokerRpcError,
  BrokerTimeoutError,
  brokerFailureToCoordError,
} from './errors.ts';
import { COORD_ASK_EVENT_TYPES, isRecipeEventType } from './events.ts';
import { channelAddress, isChannelAddress, participantAddress } from './ids.ts';
import type { CoordService } from './service.ts';
import {
  type Address,
  type CatalogMatchInput,
  type CoordCaps,
  CoordError,
  type CoordErrorCode,
  type CoordEvent,
  type CoordMessage,
  type CoordRunState,
  type CoordScope,
  type CostTier,
  type IntegrateStrategy,
  type LeaseClaims,
  type Participant,
  type ParticipantArtifact,
  type ParticipantId,
  type ParticipantState,
} from './types.ts';

export const MAX_FRAME_BYTES = 1024 * 1024; // 1 MiB

export type CoordRequestFrame = {
  readonly id: string;
  readonly auth: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
};

export type CoordResponseFrame =
  | { readonly id: string; readonly kind: 'event'; readonly data: CoordEvent | CoordMessage }
  | { readonly id: string; readonly kind: 'ok'; readonly result: unknown }
  | {
      readonly id: string;
      readonly kind: 'err';
      readonly code: CoordErrorCode;
      readonly message: string;
    };

export interface CoordMethodContext {
  readonly service: CoordService;
  readonly now: () => number;
  readonly signal?: AbortSignal;
}

export interface CoordMethodDef {
  readonly scope: CoordScope | null;
  handle(params: Record<string, unknown>, claims: LeaseClaims, ctx: CoordMethodContext): Promise<unknown>;
}

function paramString(
  params: Record<string, unknown>,
  name: string,
  opts: { required?: boolean; fallback?: string } = {},
): string | undefined {
  const raw = params[name];
  if (raw === undefined) {
    if (opts.required === true) {
      throw new CoordError('INVALID_STATE', `missing '${name}'`);
    }
    return opts.fallback;
  }
  if (typeof raw !== 'string') {
    throw new CoordError('INVALID_STATE', `'${name}' must be a string`);
  }
  if (opts.required === true && raw.trim() === '') {
    throw new CoordError('INVALID_STATE', `'${name}' must not be empty`);
  }
  return raw;
}

function paramBoolean(params: Record<string, unknown>, name: string): boolean | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new CoordError('INVALID_STATE', `'${name}' must be a boolean`);
}

function paramNumber(
  params: Record<string, unknown>,
  name: string,
  opts: { required?: boolean } = {},
): number | undefined {
  const raw = params[name];
  if (raw === undefined) {
    if (opts.required === true) {
      throw new CoordError('INVALID_STATE', `missing '${name}'`);
    }
    return undefined;
  }
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(value)) {
    throw new CoordError('INVALID_STATE', `'${name}' must be a finite number`);
  }
  return value;
}

function paramStringArray(params: Record<string, unknown>, name: string): readonly string[] | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }
  if (!Array.isArray(raw)) {
    throw new CoordError('INVALID_STATE', `'${name}' must be an array of strings`);
  }
  const items: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new CoordError('INVALID_STATE', `'${name}' must contain only strings`);
    }
    items.push(item);
  }
  return items;
}

function paramRecord(params: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
  const raw = params[name];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new CoordError('INVALID_STATE', `'${name}' must be an object`);
  }
  return raw as Record<string, unknown>;
}

function parseCostTierParam(params: Record<string, unknown>, name: string): CostTier | undefined {
  const raw = paramString(params, name);
  if (raw === undefined) return undefined;
  if (raw === 'free' || raw === 'economy' || raw === 'standard' || raw === 'frontier') {
    return raw;
  }
  throw new CoordError('INVALID_STATE', `'${name}' must be free|economy|standard|frontier`);
}

function parseAddress(raw: string, label: string): Address {
  const trimmed = raw.trim();
  if (trimmed.startsWith('channel:')) {
    try {
      return channelAddress(trimmed);
    } catch {
      throw new CoordError('INVALID_STATE', `invalid channel address '${trimmed}'`);
    }
  }
  if (!trimmed.startsWith('agent:')) {
    throw new CoordError('INVALID_STATE', `'${label}' must be an agent or channel address`);
  }
  return trimmed as Address;
}

function actorAddress(claims: LeaseClaims): Address {
  return participantAddress(claims.subjectId);
}

function resolveRecipient(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): Address {
  const raw = paramString(params, 'to', { required: true });
  if (raw === undefined) throw new CoordError('INVALID_STATE', "missing 'to'");
  const trimmed = raw.trim();
  if (trimmed === 'parent') {
    if (claims.parentId === null) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', 'caller has no parent to address');
    }
    return participantAddress(claims.parentId);
  }
  if (trimmed.startsWith('channel:')) {
    return parseAddress(trimmed, 'to');
  }
  if (trimmed.startsWith('agent:')) {
    return trimmed as Address;
  }
  const byName = service.store.getParticipantByName(claims.rootId, trimmed);
  if (byName !== null) return byName.address;
  return parseAddress(trimmed, 'to');
}

function assertSameRoot(claims: LeaseClaims, address: Address, service: CoordService): Participant | null {
  if (isChannelAddress(address)) {
    return null;
  }
  const target = service.store.getParticipantByAddress(address);
  if (target === null) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant at '${address}'`);
  }
  if (claims.kind !== 'coordinator' && target.rootId !== claims.rootId) {
    throw new CoordError('UNAUTHORISED', 'cannot address a participant outside your root');
  }
  return target;
}

function coercedInboxTo(params: Record<string, unknown>, claims: LeaseClaims): Address {
  const requested = paramString(params, 'to');
  const self = actorAddress(claims);
  if (requested === undefined) return self;
  const parsed = parseAddress(requested, 'to');
  if (isChannelAddress(parsed)) {
    return parsed;
  }
  if (claims.kind !== 'coordinator' && parsed !== self) {
    throw new CoordError('UNAUTHORISED', 'participants may only inspect their own inbox or root channels');
  }
  return parsed;
}

function resolvedRootId(params: Record<string, unknown>, claims: LeaseClaims): ParticipantId | undefined {
  if (claims.kind !== 'coordinator') return claims.rootId;
  const explicit = paramString(params, 'rootId');
  return explicit !== undefined ? (explicit as ParticipantId) : undefined;
}

function observeReturnedEvents(
  service: CoordService,
  claims: LeaseClaims,
  events: readonly CoordEvent[],
): void {
  if (events.length === 0) return;
  service.markObserved(
    claims.subjectId,
    events.map((event) => event.seq),
  );
}

async function resolveTargetParticipant(
  params: Record<string, unknown>,
  claims: LeaseClaims,
  service: CoordService,
): Promise<Participant> {
  const idOrName = paramString(params, 'participantId') ?? paramString(params, 'id');
  if (idOrName === undefined) {
    throw new CoordError('INVALID_STATE', "missing 'participantId'");
  }
  const found = await service.participants.resolve(idOrName, claims.rootId);
  if (found === null) {
    throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${idOrName}'`);
  }
  if (claims.kind !== 'coordinator' && found.rootId !== claims.rootId) {
    throw new CoordError('UNAUTHORISED', 'cannot access participant outside your root');
  }
  return found;
}

export const COORD_METHODS: Readonly<Record<string, CoordMethodDef>> = {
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
      const rootId = resolvedRootId(params, claims);
      const types = paramStringArray(params, 'types');
      const subjectId = paramString(params, 'subjectId');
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
      if (type === undefined) throw new CoordError('INVALID_STATE', "missing 'type'");
      if (!isRecipeEventType(type)) {
        throw new CoordError(
          'UNAUTHORISED',
          `only recipe.* event types may be emitted via broker (got '${type}')`,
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
      if (!cwd) throw new CoordError('INVALID_STATE', "missing 'cwd'");
      const id = paramString(params, 'id') as ParticipantId | undefined;
      const originSessionId = paramString(params, 'originSessionId');
      const kind = paramString(params, 'kind');
      const title = paramString(params, 'title');
      const meta = paramRecord(params, 'meta');
      const deadlineAt = paramNumber(params, 'deadlineAt');
      return ctx.service.runs.create({
        ...(id !== undefined ? { id } : {}),
        ...(originSessionId !== undefined ? { originSessionId } : {}),
        cwd,
        ...(kind !== undefined ? { kind } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(meta !== undefined ? { meta } : {}),
        ...(deadlineAt !== undefined ? { deadlineAt } : {}),
      });
    },
  },

  'runs.get': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const id = (paramString(params, 'id') ?? claims.rootId) as ParticipantId;
      if (claims.kind !== 'coordinator' && id !== claims.rootId) {
        throw new CoordError('UNAUTHORISED', 'cannot read run outside your root');
      }
      return ctx.service.runs.get(id);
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
      const state = paramString(params, 'state') as CoordRunState | undefined;
      const limit = paramNumber(params, 'limit');
      return ctx.service.runs.list({
        ...(cwd !== undefined ? { cwd } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(state !== undefined ? { state } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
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
      const state = paramString(params, 'state') as CoordRunState | undefined;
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

  wait: {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const afterSeq = paramNumber(params, 'afterSeq') ?? 0;
      const rootId = resolvedRootId(params, claims);
      const types = paramStringArray(params, 'types');
      const subjectId = paramString(params, 'subjectId');
      const subjectIds = paramStringArray(params, 'subjectIds');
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
      } else if (
        typeof rawMode === 'object' &&
        rawMode !== null &&
        !Array.isArray(rawMode) &&
        typeof (rawMode as Record<string, unknown>)['quorum'] === 'number'
      ) {
        const q = (rawMode as Record<string, unknown>)['quorum'] as number;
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
      if (id === undefined) throw new CoordError('INVALID_STATE', "missing 'id'");
      const cwd = paramString(params, 'cwd');
      return ctx.service.catalog.get(id, cwd !== undefined ? { cwd } : undefined);
    },
  },

  'catalog.recommend': {
    scope: 'journal-read',
    async handle(params, _claims, ctx) {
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
    async handle(_params, _claims, ctx) {
      return ctx.service.catalog.discoverAdapterModels();
    },
  },

  'catalog.set': {
    scope: 'catalog-write',
    async handle(params, _claims, ctx) {
      const id = paramString(params, 'id', { required: true });
      const adapterId = paramString(params, 'adapterId', { required: true });
      const goodFor = paramString(params, 'goodFor', { required: true });
      if (!id || !adapterId || !goodFor) throw new CoordError('INVALID_STATE', 'missing catalog fields');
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
      const scope = scopeRaw === 'user' || scopeRaw === 'workspace' ? scopeRaw : 'db';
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
      if (!id) throw new CoordError('INVALID_STATE', "missing 'id'");
      const scopeRaw = paramString(params, 'scope') ?? 'db';
      const scope = scopeRaw === 'user' || scopeRaw === 'workspace' ? scopeRaw : 'db';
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
      if (!cwd || !role || brief === undefined) {
        throw new CoordError('INVALID_STATE', 'missing spawn fields');
      }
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
            `could not attach spawning parent session '${parentSessionId}': ${
              error instanceof Error ? error.message : String(error)
            }`,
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
      const scopes = paramStringArray(params, 'scopes') as readonly CoordScope[] | undefined;
      const capsRecord = paramRecord(params, 'caps') as Partial<CoordCaps> | undefined;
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
        match = {
          capabilities: caps,
          ...(typeof matchRecord['maxCostTier'] === 'string'
            ? { maxCostTier: matchRecord['maxCostTier'] as CostTier }
            : {}),
          ...(typeof matchRecord['preferredCostTier'] === 'string'
            ? { preferredCostTier: matchRecord['preferredCostTier'] as CostTier }
            : {}),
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

  'participants.attach': {
    scope: 'spawn',
    async handle(params, claims, ctx) {
      const role = paramString(params, 'role', { required: true });
      if (!role) throw new CoordError('INVALID_STATE', "missing 'role'");
      const sessionId = paramString(params, 'sessionId');
      const cwd = paramString(params, 'cwd');
      const name = paramString(params, 'name');
      const requestedRootId = paramString(params, 'rootId') as ParticipantId | undefined;
      const rootId = claims.kind === 'coordinator' ? (requestedRootId ?? claims.rootId) : claims.rootId;
      const parentId = paramString(params, 'parentId') as ParticipantId | undefined;
      const parentSessionId = paramString(params, 'parentSessionId');
      const autoSettleRaw = paramString(params, 'autoSettle');
      const autoSettle = autoSettleRaw === 'explicit_only' ? 'explicit_only' : undefined;
      return ctx.service.participants.attach(
        {
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(cwd !== undefined ? { cwd } : {}),
          role,
          ...(name !== undefined ? { name } : {}),
          rootId,
          ...(parentId !== undefined ? { parentId } : {}),
          ...(parentSessionId !== undefined ? { parentSessionId } : {}),
          ...(autoSettle !== undefined ? { autoSettle } : {}),
        },
        claims,
      );
    },
  },

  'participants.cancel': {
    scope: null,
    async handle(params, claims, ctx) {
      const target = await resolveTargetParticipant(params, claims, ctx.service);
      ctx.service.authority.authorize(claims, {
        scope: target.id === claims.subjectId ? 'cancel-self' : 'cancel-child',
        target: { participantId: target.id, parentId: target.parentId },
      });
      const reason = paramString(params, 'reason');
      const cascade = paramBoolean(params, 'cascade') ?? false;
      await ctx.service.participants.cancel(target.id, reason, { cascade });
      return ctx.service.store.getParticipant(target.id);
    },
  },

  'participants.progress': {
    scope: 'report',
    async handle(params, claims, ctx) {
      const body = paramString(params, 'body', { required: true });
      if (!body) throw new CoordError('INVALID_STATE', "missing 'body'");
      const to =
        claims.parentId !== null ? participantAddress(claims.parentId) : participantAddress(claims.rootId);
      return ctx.service.mailbox.send({
        from: actorAddress(claims),
        to,
        rootId: claims.rootId,
        kind: 'progress',
        body,
      });
    },
  },

  'participants.report': {
    scope: 'report',
    async handle(params, claims, ctx) {
      const outcomeRaw = paramString(params, 'outcome', { required: true });
      if (outcomeRaw !== 'succeeded' && outcomeRaw !== 'failed' && outcomeRaw !== 'blocked') {
        throw new CoordError('INVALID_STATE', "outcome must be 'succeeded', 'failed', or 'blocked'");
      }
      const summary = paramString(params, 'summary', { required: true });
      if (!summary) throw new CoordError('INVALID_STATE', "missing 'summary'");
      const rawArtifacts = params['artifacts'];
      const artifacts: ParticipantArtifact[] = [];
      if (Array.isArray(rawArtifacts)) {
        for (const item of rawArtifacts) {
          if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
            const rec = item as Record<string, unknown>;
            if (typeof rec['label'] === 'string' && typeof rec['path'] === 'string') {
              artifacts.push({ label: rec['label'], path: rec['path'] });
            }
          }
        }
      }
      const to =
        claims.parentId !== null ? participantAddress(claims.parentId) : participantAddress(claims.rootId);
      await ctx.service.mailbox.send({
        from: actorAddress(claims),
        to,
        rootId: claims.rootId,
        kind: 'report',
        body: summary,
      });
      return ctx.service.watch.recordReport({
        participantId: claims.subjectId,
        outcome: outcomeRaw,
        summary,
        ...(artifacts.length > 0 ? { artifacts } : {}),
      });
    },
  },

  'messages.send': {
    scope: 'message',
    async handle(params, claims, ctx) {
      const to = resolveRecipient(params, claims, ctx.service);
      const target = assertSameRoot(claims, to, ctx.service);
      const from = actorAddress(claims);
      const kind = (paramString(params, 'kind', {
        fallback: isChannelAddress(to) ? 'notice' : 'instruction',
      }) ?? 'instruction') as CoordMessage['kind'];
      if (
        claims.kind !== 'coordinator' &&
        (kind === 'escalation' || kind === 'report' || kind === 'answer')
      ) {
        throw new CoordError('UNAUTHORISED', `participants cannot forge '${kind}' messages via send`);
      }
      if (isChannelAddress(to) && (kind === 'escalation' || kind === 'report' || kind === 'answer')) {
        throw new CoordError('INVALID_STATE', `cannot post '${kind}' message to shared channel`);
      }
      const body = paramString(params, 'body', { required: true });
      if (body === undefined) throw new CoordError('INVALID_STATE', "missing 'body'");
      const threadId = paramString(params, 'threadId');
      const replyToId = paramString(params, 'replyToId');
      const options = paramStringArray(params, 'options');
      const wake = paramBoolean(params, 'wake') ?? true;
      const onBusyRaw = paramString(params, 'onBusy');
      const onBusy = onBusyRaw === 'steer' ? 'steer' : 'queue';
      const idempotencyKey = paramString(params, 'idempotencyKey');
      const meta = paramRecord(params, 'meta');

      if (
        target !== null &&
        onBusy === 'steer' &&
        claims.kind !== 'coordinator' &&
        target.id !== claims.subjectId &&
        !isDescendant(ctx.service.store, claims.subjectId, target.id)
      ) {
        throw new CoordError('UNAUTHORISED', 'only a coordinator or parent may steer another participant');
      }

      if (
        target !== null &&
        wake &&
        (kind === 'instruction' || kind === 'question') &&
        target.sessionId !== null &&
        target.state === 'cancelled'
      ) {
        throw new CoordError('INVALID_STATE', `cannot wake cancelled participant '${target.id}'`);
      }

      const explicitChannelRoot =
        isChannelAddress(to) && claims.kind === 'coordinator'
          ? (paramString(params, 'rootId') as ParticipantId | undefined)
          : undefined;
      const effectiveRootId = target !== null ? target.rootId : (explicitChannelRoot ?? claims.rootId);
      if (ctx.service.store.countMessagesByRoot(effectiveRootId) >= claims.caps.maxMessagesPerRoot) {
        throw new CoordError(
          'CAP_EXCEEDED',
          `root '${effectiveRootId}' reached maxMessagesPerRoot (${claims.caps.maxMessagesPerRoot})`,
        );
      }

      const msg = await ctx.service.mailbox.send({
        from,
        to,
        rootId: effectiveRootId,
        kind,
        body,
        ...(threadId !== undefined ? { threadId } : {}),
        ...(replyToId !== undefined ? { replyToId: replyToId as CoordMessage['id'] } : {}),
        ...(options !== undefined ? { options } : {}),
        ...(meta !== undefined ? { meta } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      });

      const shouldWake =
        target !== null &&
        wake &&
        (kind === 'instruction' || kind === 'question') &&
        target.sessionId !== null;
      if (shouldWake) {
        if (kind === 'question') {
          await ctx.service.wakeForMessage(msg);
        } else {
          await ctx.service.participants.prompt(target.id, `[message from ${from}] ${body}`, { onBusy });
        }
      }
      return msg;
    },
  },

  'messages.reply': {
    scope: 'message',
    async handle(params, claims, ctx) {
      const messageId = paramString(params, 'messageId', { required: true });
      if (messageId === undefined) throw new CoordError('INVALID_STATE', "missing 'messageId'");
      const answer = paramString(params, 'answer');
      const optionId = paramString(params, 'option');
      const resolvedAnswer = answer ?? optionId;
      if (resolvedAnswer === undefined || resolvedAnswer.trim() === '') {
        throw new CoordError('INVALID_STATE', "missing 'answer' or 'option'");
      }
      const detail = paramString(params, 'detail');
      const question = ctx.service.store.getMessage(messageId as CoordMessage['id']);
      if (question === null) throw new CoordError('MESSAGE_NOT_FOUND', `no message '${messageId}'`);
      if (optionId !== undefined) {
        const validOptionIds = question.meta?.['optionIds'];
        if (
          Array.isArray(validOptionIds) &&
          validOptionIds.length > 0 &&
          !validOptionIds.includes(optionId)
        ) {
          throw new CoordError(
            'INVALID_STATE',
            `invalid option '${optionId}' (expected one of: ${validOptionIds.join(', ')})`,
          );
        }
      }
      if (claims.kind !== 'coordinator') {
        const sender = ctx.service.store.getParticipantByAddress(question.from);
        if (question.kind === 'escalation') {
          if (sender?.id === claims.subjectId) {
            throw new CoordError('UNAUTHORISED', 'a participant cannot answer its own escalation');
          }
          if (question.meta?.['delegatedAllowed'] === false) {
            throw new CoordError(
              'UNAUTHORISED',
              'escalation requires coordinator or human authority (delegation policy)',
            );
          }
        }
        const self = actorAddress(claims);
        const addressedToSelf = question.to === self;
        const fromDescendant =
          sender !== null && isDescendant(ctx.service.store, claims.subjectId, sender.id);
        const participatedInThread =
          question.kind === 'question' &&
          question.threadId !== undefined &&
          question.rootId === claims.rootId &&
          (sender === null || sender.rootId === claims.rootId) &&
          (ctx.service.store.listMessages({
            rootId: claims.rootId,
            threadId: question.threadId,
            from: self,
            limit: 1,
          }).length > 0 ||
            ctx.service.store.listMessages({
              rootId: claims.rootId,
              threadId: question.threadId,
              to: self,
              limit: 1,
            }).length > 0);
        if (!addressedToSelf && !fromDescendant && !participatedInThread) {
          throw new CoordError('UNAUTHORISED', 'message is not addressed to this participant');
        }
      }

      if (question.kind === 'escalation' && ctx.service.attention !== undefined) {
        const attentionKind = question.meta?.['attentionKind'];
        const outcome =
          optionId !== undefined || attentionKind !== 'question'
            ? ({ type: 'selected', optionId: optionId ?? resolvedAnswer } as const)
            : ({ type: 'answers', values: { answer: resolvedAnswer } } as const);
        await ctx.service.attention.resolve(question.id, outcome);
        return ctx.service.store.getMessage(question.id);
      }

      return ctx.service.mailbox.reply(messageId as CoordMessage['id'], {
        answer: resolvedAnswer,
        ...(detail !== undefined ? { detail } : {}),
        from: actorAddress(claims),
      });
    },
  },

  'messages.inbox': {
    scope: 'inbox',
    async handle(params, claims, ctx) {
      const to = coercedInboxTo(params, claims);
      const targetParticipant = isChannelAddress(to) ? null : ctx.service.store.getParticipantByAddress(to);
      const rootId = resolvedRootId(params, claims) ?? targetParticipant?.rootId ?? claims.rootId;
      const afterSeq = paramNumber(params, 'afterSeq');
      const status = paramStringArray(params, 'status');
      const kind = paramStringArray(params, 'kind');
      const threadId = paramString(params, 'threadId');
      const replyToId = paramString(params, 'replyToId');
      const limit = paramNumber(params, 'limit');
      const markDelivered = paramBoolean(params, 'markDelivered');
      return ctx.service.mailbox.inbox({
        to,
        ...(rootId !== undefined ? { rootId } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(status !== undefined ? { status: status as readonly CoordMessage['status'][] } : {}),
        ...(kind !== undefined ? { kind: kind as readonly CoordMessage['kind'][] } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
        ...(replyToId !== undefined ? { replyToId: replyToId as CoordMessage['id'] } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(markDelivered !== undefined ? { markDelivered } : {}),
      });
    },
  },

  'messages.wait': {
    scope: 'inbox',
    async handle(params, claims, ctx) {
      const to = coercedInboxTo(params, claims);
      const targetParticipant = isChannelAddress(to) ? null : ctx.service.store.getParticipantByAddress(to);
      const rootId = resolvedRootId(params, claims) ?? targetParticipant?.rootId ?? claims.rootId;
      const afterSeq = paramNumber(params, 'afterSeq');
      const kind = paramStringArray(params, 'kind');
      const threadId = paramString(params, 'threadId');
      const replyToId = paramString(params, 'replyToId');
      const timeoutMs = paramNumber(params, 'timeoutMs');
      return ctx.service.mailbox.waitForMessage({
        to,
        ...(rootId !== undefined ? { rootId } : {}),
        ...(afterSeq !== undefined ? { afterSeq } : {}),
        ...(kind !== undefined ? { kind: kind as readonly CoordMessage['kind'][] } : {}),
        ...(threadId !== undefined ? { threadId } : {}),
        ...(replyToId !== undefined ? { replyToId: replyToId as CoordMessage['id'] } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      });
    },
  },

  'state.get': {
    scope: 'state-read',
    async handle(params, claims, ctx) {
      const key = paramString(params, 'key', { required: true });
      if (key === undefined) throw new CoordError('INVALID_STATE', "missing 'key'");
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      return ctx.service.state.get(rootId, key);
    },
  },

  'state.put': {
    scope: 'state-write',
    async handle(params, claims, ctx) {
      const key = paramString(params, 'key', { required: true });
      if (key === undefined) throw new CoordError('INVALID_STATE', "missing 'key'");
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const expectedVersion = paramNumber(params, 'expectedVersion');
      return ctx.service.state.put(rootId, key, params['value'], {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        updatedBy: actorAddress(claims),
      });
    },
  },

  'state.list': {
    scope: 'state-read',
    async handle(params, claims, ctx) {
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const prefix = paramString(params, 'prefix');
      const limit = paramNumber(params, 'limit');
      return ctx.service.state.list(rootId, {
        ...(prefix !== undefined ? { prefix } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
    },
  },

  'state.delete': {
    scope: 'state-write',
    async handle(params, claims, ctx) {
      const key = paramString(params, 'key', { required: true });
      if (key === undefined) throw new CoordError('INVALID_STATE', "missing 'key'");
      const rootId = resolvedRootId(params, claims) ?? claims.rootId;
      const expectedVersion = paramNumber(params, 'expectedVersion');
      const deleted = await ctx.service.state.delete(rootId, key, {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        updatedBy: actorAddress(claims),
      });
      return { deleted };
    },
  },

  'workspace.diff': {
    scope: 'workspace-diff',
    async handle(params, claims, ctx) {
      if (!ctx.service.workspace) {
        throw new CoordError('WORKTREE_UNAVAILABLE', 'workspace port is not configured');
      }
      const target = await resolveTargetParticipant(params, claims, ctx.service);
      if (claims.kind !== 'coordinator') {
        const caller = ctx.service.store.getParticipant(claims.subjectId);
        const explicitlyGranted =
          target.rootId === claims.rootId && caller?.inspectParticipantIds?.includes(target.id) === true;
        if (!explicitlyGranted) {
          ctx.service.authority.authorize(claims, {
            scope: 'workspace-diff',
            target: { participantId: target.id, parentId: target.parentId },
          });
        }
      }
      const lease = target.workspace ?? ctx.service.store.getWorkspaceByParticipant(target.id);
      if (!lease) {
        throw new CoordError('WORKTREE_UNAVAILABLE', `participant '${target.id}' has no isolated workspace`);
      }
      const stat = paramBoolean(params, 'stat');
      return ctx.service.workspace.diff(lease, stat !== undefined ? { stat } : undefined);
    },
  },

  'workspace.integrate': {
    scope: 'workspace-integrate',
    async handle(params, claims, ctx) {
      const target = await resolveTargetParticipant(params, claims, ctx.service);
      if (claims.kind !== 'coordinator') {
        ctx.service.authority.authorize(claims, {
          scope: 'workspace-integrate',
          target: { participantId: target.id, parentId: target.parentId },
        });
      }
      const strategyRaw = paramString(params, 'strategy', { required: true });
      if (
        strategyRaw !== 'merge' &&
        strategyRaw !== 'patch' &&
        strategyRaw !== 'cherry-pick' &&
        strategyRaw !== 'discard'
      ) {
        throw new CoordError('INVALID_STATE', "strategy must be 'merge'|'patch'|'cherry-pick'|'discard'");
      }
      const strategy: IntegrateStrategy = strategyRaw;
      const keepConflict = paramBoolean(params, 'keepConflict');
      const keepWorktree = paramBoolean(params, 'keepWorktree');
      const dryRun = paramBoolean(params, 'dryRun');

      return ctx.service.integrateWorkspace(target.id, {
        strategy,
        ...(keepConflict !== undefined ? { keepConflict } : {}),
        ...(keepWorktree !== undefined ? { keepWorktree } : {}),
        ...(dryRun !== undefined ? { dryRun } : {}),
      });
    },
  },

  'coord.status': {
    scope: 'journal-read',
    async handle(params, claims, ctx) {
      const rootId = resolvedRootId(params, claims);
      const roleFilter = paramString(params, 'role');
      const stateFilter = paramString(params, 'state') as ParticipantState | undefined;
      const participants = ctx.service.store.listParticipants({
        ...(rootId !== undefined ? { rootId } : {}),
        ...(roleFilter !== undefined ? { role: roleFilter } : {}),
        ...(stateFilter !== undefined ? { state: stateFilter } : {}),
      });
      const pendingQuestions = ctx.service.store.listMessages({
        ...(rootId !== undefined ? { rootId } : {}),
        status: ['pending', 'delivered'],
        kind: ['question', 'escalation'],
      });
      return {
        headSeq: ctx.service.store.headSeq(),
        participants,
        pendingQuestions,
      };
    },
  },
};

export interface CoordServerOptions {
  readonly service: CoordService;
  readonly endpoint: string;
  readonly transport?: 'unix' | 'pipe' | 'tcp';
  readonly now?: () => number;
  readonly onActivity?: () => void;
  readonly activeConnectionsChanged?: (count: number) => void;
}

export interface CoordServer {
  readonly endpoint: string;
  readonly transport: 'unix' | 'pipe' | 'tcp';
  readonly connectionCount: () => number;
  close(): Promise<void>;
}

function parseTcpEndpoint(endpoint: string): { host: string; port: number } {
  const cleaned = endpoint.startsWith('tcp://') ? endpoint.slice('tcp://'.length) : endpoint;
  const separator = cleaned.lastIndexOf(':');
  if (separator <= 0) throw new CoordError('INVALID_STATE', `invalid TCP endpoint '${endpoint}'`);
  const host = cleaned.slice(0, separator);
  const port = Number(cleaned.slice(separator + 1));
  if (!Number.isFinite(port) || port <= 0) {
    throw new CoordError('INVALID_STATE', `invalid TCP port in '${endpoint}'`);
  }
  return { host, port };
}

export async function dispatchCoordRequest(
  service: CoordService,
  frame: CoordRequestFrame,
  now: () => number,
  signal?: AbortSignal,
): Promise<CoordResponseFrame> {
  const claims = await service.authority.verify(frame.auth);
  if (claims === null) {
    return {
      id: frame.id,
      kind: 'err',
      code: 'UNAUTHORISED',
      message: 'invalid, expired, or revoked lease token',
    };
  }
  if (!Object.hasOwn(COORD_METHODS, frame.method)) {
    return {
      id: frame.id,
      kind: 'err',
      code: 'INVALID_STATE',
      message: `unknown method '${frame.method}'`,
    };
  }
  const def = COORD_METHODS[frame.method];
  if (def === undefined) {
    return {
      id: frame.id,
      kind: 'err',
      code: 'INVALID_STATE',
      message: `unknown method '${frame.method}'`,
    };
  }
  try {
    if (def.scope !== null) service.authority.authorize(claims, { scope: def.scope });
    const result = await def.handle(frame.params, claims, {
      service,
      now,
      ...(signal !== undefined ? { signal } : {}),
    });
    return { id: frame.id, kind: 'ok', result };
  } catch (error) {
    if (error instanceof CoordError) {
      return { id: frame.id, kind: 'err', code: error.code, message: error.message };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { id: frame.id, kind: 'err', code: 'INVALID_STATE', message };
  }
}

export function createCoordServer(opts: CoordServerOptions): Promise<CoordServer> {
  const { service, endpoint } = opts;
  const transport = opts.transport ?? (endpoint.startsWith('/') ? 'unix' : 'pipe');
  const now = opts.now ?? (() => Date.now());
  const sockets = new Set<Socket>();

  if (transport === 'unix') {
    try {
      unlinkSync(endpoint);
    } catch {
      // No stale socket file (or it was not removable); listen will report real failures.
    }
  }

  const MAX_CONCURRENT_PER_SOCKET = 32;

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    opts.activeConnectionsChanged?.(sockets.size);
    const disconnectController = new AbortController();
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let inFlight = 0;
    const pendingLines: string[] = [];

    const writeLine = (payload: string): void => {
      if (!socket.destroyed) socket.write(payload);
    };

    const drainLines = (): void => {
      while (inFlight < MAX_CONCURRENT_PER_SOCKET && pendingLines.length > 0 && !socket.destroyed) {
        const nextLine = pendingLines.shift();
        if (nextLine === undefined) break;
        inFlight += 1;
        void handleLine(socket, nextLine, disconnectController.signal).finally(() => {
          inFlight -= 1;
          drainLines();
        });
      }
    };

    socket.on('data', (chunk: Buffer | string) => {
      opts.onActivity?.();
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline < 0) {
          if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) {
            writeLine(
              `${JSON.stringify({
                id: '',
                kind: 'err',
                code: 'CAP_EXCEEDED',
                message: `request frame exceeds ${MAX_FRAME_BYTES} bytes`,
              })}\n`,
            );
            socket.destroy();
          }
          break;
        }
        const rawLine = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (Buffer.byteLength(rawLine, 'utf8') > MAX_FRAME_BYTES) {
          writeLine(
            `${JSON.stringify({
              id: '',
              kind: 'err',
              code: 'CAP_EXCEEDED',
              message: `request frame exceeds ${MAX_FRAME_BYTES} bytes`,
            })}\n`,
          );
          socket.destroy();
          return;
        }
        const line = rawLine.trim();
        if (line === '') continue;
        pendingLines.push(line);
      }
      drainLines();
    });
    const onDisconnect = (): void => {
      decoder.end();
      disconnectController.abort();
      sockets.delete(socket);
      opts.activeConnectionsChanged?.(sockets.size);
    };
    socket.on('close', onDisconnect);
    socket.on('error', onDisconnect);
  });

  const handleLine = async (socket: Socket, line: string, signal: AbortSignal): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      if (!socket.destroyed) {
        socket.write(
          `${JSON.stringify({
            id: '',
            kind: 'err',
            code: 'INVALID_STATE',
            message: 'invalid JSON request frame',
          })}\n`,
        );
      }
      return;
    }
    const record =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    const id = typeof record['id'] === 'string' ? record['id'] : '';
    const auth = typeof record['auth'] === 'string' ? record['auth'] : '';
    const method = typeof record['method'] === 'string' ? record['method'] : '';
    const paramsRecord = record['params'];
    const params =
      typeof paramsRecord === 'object' && paramsRecord !== null && !Array.isArray(paramsRecord)
        ? (paramsRecord as Record<string, unknown>)
        : {};
    const response = await dispatchCoordRequest(service, { id, auth, method, params }, now, signal);
    if (!socket.destroyed) socket.write(`${JSON.stringify(response)}\n`);
  };

  return new Promise<CoordServer>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      if (transport === 'unix') {
        try {
          chmodSync(endpoint, 0o600);
        } catch {
          // Best-effort permissions; failure to chmod is surfaced by the host check.
        }
      }
      resolve({
        endpoint,
        transport,
        connectionCount: () => sockets.size,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of [...sockets]) socket.destroy();
            sockets.clear();
            server.close(() => done());
          }),
      });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    if (transport === 'tcp') {
      const tcp = parseTcpEndpoint(endpoint);
      server.listen(tcp.port, tcp.host);
    } else {
      server.listen(endpoint);
    }
  });
}

export interface CoordClientOptions {
  readonly endpoint: string;
  readonly transport?: 'unix' | 'pipe' | 'tcp';
  readonly token: string;
  readonly timeoutMs?: number;
}

export interface CoordClient {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

let requestCounter = 0;

type ParsedResponse =
  | { readonly kind: 'skip' }
  | { readonly kind: 'done'; readonly frame: CoordResponseFrame }
  | { readonly kind: 'invalid'; readonly reason: string };

/** Interpret one NDJSON response line for request `id`. */
function parseResponseLine(line: string, id: string): ParsedResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { kind: 'invalid', reason: 'broker returned invalid JSON response' };
  }
  const record =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const errFrame = (): CoordResponseFrame => ({
    id,
    kind: 'err',
    code: typeof record['code'] === 'string' ? (record['code'] as CoordErrorCode) : 'INVALID_STATE',
    message: typeof record['message'] === 'string' ? record['message'] : '',
  });
  if (record['id'] === '' && record['kind'] === 'err') return { kind: 'done', frame: errFrame() };
  if (record['id'] !== id) return { kind: 'skip' };
  const kind = record['kind'];
  if (kind === 'ok') return { kind: 'done', frame: { id, kind: 'ok', result: record['result'] } };
  if (kind === 'err') return { kind: 'done', frame: errFrame() };
  if (kind === 'event') {
    return { kind: 'done', frame: { id, kind: 'event', data: record['data'] as CoordEvent | CoordMessage } };
  }
  return { kind: 'invalid', reason: 'broker returned an unknown response frame' };
}

/**
 * One broker RPC as a scoped Effect: the socket is an acquired resource whose
 * finalizer always destroys it, and one timeout bounds connect + response.
 */
export function coordCallEffect(
  opts: CoordClientOptions,
  method: string,
  params: Record<string, unknown> = {},
): Effect.Effect<CoordResponseFrame, BrokerClientFailure> {
  const transport = opts.transport ?? (opts.endpoint.startsWith('/') ? 'unix' : 'pipe');
  let connected = false;
  const acquireSocket = Effect.acquireRelease(
    Effect.callback<Socket, BrokerConnectError>((resume) => {
      const socket =
        transport === 'tcp'
          ? (() => {
              const tcp = parseTcpEndpoint(opts.endpoint);
              return connect({ host: tcp.host, port: tcp.port });
            })()
          : connect(opts.endpoint);
      let done = false;
      const removeConnectListeners = (): void => {
        socket.removeAllListeners('connect');
        socket.removeAllListeners('error');
      };
      socket.once('error', (cause) => {
        if (done) return;
        done = true;
        removeConnectListeners();
        socket.destroy();
        resume(Effect.fail(new BrokerConnectError({ socketPath: opts.endpoint, cause })));
      });
      socket.once('connect', () => {
        if (done) return;
        done = true;
        socket.removeAllListeners('error');
        socket.removeAllListeners('connect');
        connected = true;
        resume(Effect.succeed(socket));
      });
      return Effect.sync(() => {
        if (done) return;
        done = true;
        removeConnectListeners();
        socket.destroy();
      });
    }),
    (socket) => Effect.sync(() => socket.destroy()),
  );
  const program = Effect.gen(function* () {
    const socket = yield* acquireSocket;
    requestCounter += 1;
    const id = `req_${requestCounter}`;
    const frame: CoordRequestFrame = { id, auth: opts.token, method, params };
    return yield* Effect.callback<CoordResponseFrame, BrokerClientFailure>((resume) => {
      let buffer = '';
      const decoder = new StringDecoder('utf8');
      socket.on('data', (chunk: Buffer | string) => {
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        for (;;) {
          const newline = buffer.indexOf('\n');
          if (newline < 0) break;
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line === '') continue;
          const parsed = parseResponseLine(line, id);
          if (parsed.kind === 'skip') continue;
          if (parsed.kind === 'invalid')
            resume(Effect.fail(new BrokerProtocolError({ reason: parsed.reason })));
          else resume(Effect.succeed(parsed.frame));
          return;
        }
      });
      socket.on('error', (error) => resume(Effect.fail(new BrokerRpcError({ error }))));
      socket.on('close', () =>
        resume(
          Effect.fail(new BrokerProtocolError({ reason: 'broker closed the connection before responding' })),
        ),
      );
      socket.write(`${JSON.stringify(frame)}\n`);
    });
  }).pipe(Effect.scoped);
  if (opts.timeoutMs === undefined) return program;
  const timeoutMs = opts.timeoutMs;
  return program.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => Effect.fail(new BrokerTimeoutError({ method: connected ? method : '', timeoutMs })),
    }),
  );
}

export function createCoordClient(opts: CoordClientOptions): CoordClient {
  return {
    async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      const exit = await Effect.runPromiseExit(coordCallEffect(opts, method, params));
      if (Exit.isFailure(exit)) {
        const expected = Cause.findErrorOption(exit.cause);
        if (Option.isSome(expected)) throw brokerFailureToCoordError(expected.value);
        throw Cause.squash(exit.cause);
      }
      const response = exit.value;
      if (response.kind === 'err') throw new CoordError(response.code, response.message);
      if (response.kind === 'ok') return response.result as T;
      throw new CoordError('INVALID_STATE', 'unexpected event frame before response');
    },
  };
}
