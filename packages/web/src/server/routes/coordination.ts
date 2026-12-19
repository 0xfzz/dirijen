/**
 * `/api/coordination/*` — HTTP + SSE control plane for coordination primitives.
 *
 * Bridges `@dirijen/coordination` into `@dirijen/web` behind auth middleware,
 * sharing `webDb.db` and `ServerHookPipeline` with `coord.sock` IPC.
 */

import {
  type Address,
  CoordError,
  type CoordErrorCode,
  type CoordRunState,
  type CoordService,
  type CostTier,
  type IntegrateStrategy,
  type MessageId,
  type ParticipantId,
  type ParticipantState,
} from '@dirijen/coordination';
import { isChannelAddress, RECIPE_EVENT_PREFIX } from '@dirijen/web-sdk';
import type { ServerHookPipeline } from '@dirijen/web-sdk/server';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { parseJsonBody, parseQuery, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';

const COORD_ERROR_HTTP_STATUS: Readonly<Record<CoordErrorCode, ContentfulStatusCode>> = {
  PARTICIPANT_NOT_FOUND: 404,
  MESSAGE_NOT_FOUND: 404,
  MODEL_NOT_FOUND: 404,
  CATALOG_NO_MATCH: 404,
  UNAUTHORISED: 403,
  LEASE_REVOKED: 403,
  COST_TIER_EXCEEDED: 403,
  MODEL_NOT_CATALOGED: 403,
  CAP_EXCEEDED: 403,
  MAX_DEPTH_EXCEEDED: 403,
  WORKTREE_CONFLICT: 409,
  TARGET_IN_OTHER_RUN: 409,
  VERSION_CONFLICT: 409,
  WORKTREE_UNAVAILABLE: 503,
  INVALID_STATE: 400,
  MODEL_REQUIRED: 400,
};

export function toHttpError(error: unknown): never {
  if (error instanceof CoordError) {
    throw new HttpError(COORD_ERROR_HTTP_STATUS[error.code] ?? 400, error.code, error.message);
  }
  throw error;
}

const catalogQuerySchema = v.object({
  cwd: v.optional(v.string()),
  onlyReady: v.optional(v.string()),
  capability: v.optional(v.string()),
  maxCostTier: v.optional(v.picklist(['free', 'economy', 'standard', 'frontier'])),
  discover: v.optional(v.string()),
});

const upsertCatalogSchema = v.object({
  title: v.optional(v.string()),
  adapterId: v.pipe(v.string(), v.minLength(1)),
  model: v.nullable(v.string()),
  costTier: v.optional(v.picklist(['free', 'economy', 'standard', 'frontier'])),
  capabilities: v.optional(v.array(v.string())),
  goodFor: v.pipe(v.string(), v.minLength(1)),
  avoidFor: v.optional(v.string()),
  effort: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  priority: v.optional(v.number()),
  enabled: v.optional(v.boolean()),
  scope: v.optional(v.picklist(['db', 'user', 'workspace'])),
  cwd: v.optional(v.string()),
});

const participantsQuerySchema = v.object({
  rootId: v.optional(v.string()),
  parentId: v.optional(v.string()),
  role: v.optional(v.string()),
  state: v.optional(
    v.picklist(['queued', 'running', 'waiting', 'blocked', 'completed', 'failed', 'cancelled']),
  ),
});

const recommendCatalogSchema = v.object({
  capabilities: v.array(v.string()),
  maxCostTier: v.optional(v.picklist(['free', 'economy', 'standard', 'frontier'])),
  preferredCostTier: v.optional(v.picklist(['free', 'economy', 'standard', 'frontier'])),
  adapterId: v.optional(v.string()),
  excludeProfiles: v.optional(v.array(v.string())),
  cwd: v.optional(v.string()),
});

const runsQuerySchema = v.object({
  cwd: v.optional(v.string()),
  kind: v.optional(v.string()),
  state: v.optional(v.picklist(['active', 'completed', 'failed', 'cancelled'])),
  limit: v.optional(v.string()),
});

const createRunSchema = v.object({
  id: v.optional(v.string()),
  originSessionId: v.optional(v.nullable(v.string())),
  cwd: v.pipe(v.string(), v.minLength(1)),
  kind: v.optional(v.string()),
  title: v.optional(v.string()),
  deadlineAt: v.optional(v.nullable(v.number())),
  meta: v.optional(v.record(v.string(), v.unknown())),
});

const updateRunSchema = v.object({
  kind: v.optional(v.string()),
  title: v.optional(v.string()),
  state: v.optional(v.picklist(['active', 'completed', 'failed', 'cancelled'])),
  deadlineAt: v.optional(v.nullable(v.number())),
  meta: v.optional(v.record(v.string(), v.unknown())),
});

const closeRunSchema = v.object({
  state: v.optional(v.picklist(['completed', 'failed', 'cancelled'])),
  cancelActive: v.optional(v.boolean()),
  reason: v.optional(v.string()),
});

const putStateSchema = v.object({
  value: v.unknown(),
  expectedVersion: v.optional(v.number()),
  updatedBy: v.optional(v.string()),
});

const appendRecipeEventSchema = v.object({
  type: v.pipe(v.string(), v.minLength(1)),
  subjectId: v.optional(v.string()),
  data: v.optional(v.record(v.string(), v.unknown())),
});

const journalQuerySchema = v.object({
  afterSeq: v.optional(v.string()),
  beforeSeq: v.optional(v.string()),
  rootId: v.optional(v.string()),
  types: v.optional(v.string()),
  subjectId: v.optional(v.string()),
  limit: v.optional(v.string()),
});

const messagesQuerySchema = v.object({
  to: v.optional(v.string()),
  rootId: v.optional(v.string()),
  threadId: v.optional(v.string()),
  status: v.optional(v.string()),
  limit: v.optional(v.string()),
});

const replyBodySchema = v.object({
  answer: v.optional(v.string()),
  option: v.optional(v.string()),
  detail: v.optional(v.string()),
});

const cancelBodySchema = v.object({
  reason: v.optional(v.string()),
  cascade: v.optional(v.boolean()),
});

const integrateBodySchema = v.object({
  strategy: v.picklist(['merge', 'patch', 'cherry-pick', 'discard']),
  keepConflict: v.optional(v.boolean()),
  keepWorktree: v.optional(v.boolean()),
  dryRun: v.optional(v.boolean()),
});

const sendBodySchema = v.object({
  to: v.pipe(v.string(), v.minLength(1)),
  from: v.optional(v.string()),
  fromSessionId: v.optional(v.string()),
  rootId: v.optional(v.string()),
  kind: v.optional(v.picklist(['instruction', 'question', 'notice', 'progress'])),
  body: v.pipe(v.string(), v.minLength(1)),
  threadId: v.optional(v.string()),
  replyToId: v.optional(v.string()),
  options: v.optional(v.array(v.string())),
  meta: v.optional(v.record(v.string(), v.unknown())),
  idempotencyKey: v.optional(v.string()),
  wake: v.optional(v.boolean()),
  onBusy: v.optional(v.picklist(['queue', 'steer'])),
});

async function buildRunSnapshot(service: CoordService, rootId: ParticipantId, sessionId: string | null) {
  const run = service.store.getRun(rootId);
  const participants = service.store.listParticipants({ rootId });
  const rootParticipant = participants.find((p) => p.id === rootId) ?? null;
  const selfParticipant =
    (sessionId !== null ? service.store.getParticipantBySessionId(sessionId) : null) ?? rootParticipant;
  const messages = service.store.listMessages({ rootId, limit: 200 });
  const stateEntries = await service.state.list(rootId, { limit: 100 });
  const journal = await service.journal.read({ rootId, tail: true, limit: 200 });
  const pendingAnswerCount = service.store.listMessages({
    rootId,
    status: ['pending', 'delivered'],
    kind: ['question', 'escalation'],
  }).length;
  return {
    sessionId,
    rootId,
    ...(run !== null ? { run } : {}),
    selfParticipant,
    ...(selfParticipant?.caps !== undefined ? { caps: selfParticipant.caps } : {}),
    participants,
    messages,
    stateEntries,
    events: journal.events,
    headSeq: journal.headSeq,
    truncated: journal.truncated,
    pendingAnswerCount,
  };
}

export function createCoordinationRoutesModule(
  service: CoordService,
  hooks?: ServerHookPipeline,
): WireModule {
  return {
    name: 'coordination',
    register(app) {
      app.get('/api/coordination/catalog', async (c) => {
        const q = parseQuery(c, catalogQuerySchema);
        try {
          if (q.discover === 'true' || q.discover === '1') {
            return c.json({ adapters: await service.catalog.discoverAdapterModels() });
          }
          const entries = await service.catalog.list({
            ...(q.cwd !== undefined ? { cwd: q.cwd } : {}),
            ...(q.onlyReady !== undefined
              ? { onlyReady: q.onlyReady === 'true' || q.onlyReady === '1' }
              : {}),
            ...(q.capability !== undefined ? { capability: q.capability } : {}),
            ...(q.maxCostTier !== undefined ? { maxCostTier: q.maxCostTier as CostTier } : {}),
          });
          return c.json({ entries });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.post('/api/coordination/catalog/recommend', async (c) => {
        const body = await parseJsonBody(c, recommendCatalogSchema);
        try {
          const recommendation = await service.catalog.recommend(
            {
              capabilities: body.capabilities,
              ...(body.maxCostTier !== undefined ? { maxCostTier: body.maxCostTier as CostTier } : {}),
              ...(body.preferredCostTier !== undefined
                ? { preferredCostTier: body.preferredCostTier as CostTier }
                : {}),
              ...(body.adapterId !== undefined ? { adapterId: body.adapterId } : {}),
              ...(body.excludeProfiles !== undefined ? { excludeProfiles: body.excludeProfiles } : {}),
            },
            body.cwd !== undefined ? { cwd: body.cwd } : undefined,
          );
          return c.json({ recommendations: [recommendation] });
        } catch (error) {
          if (error instanceof CoordError && error.code === 'CATALOG_NO_MATCH') {
            return c.json({ recommendations: [] });
          }
          toHttpError(error);
        }
      });

      app.get('/api/coordination/catalog/:id', async (c) => {
        const id = c.req.param('id');
        const cwd = c.req.query('cwd');
        try {
          const profile = await service.catalog.get(id, cwd !== undefined ? { cwd } : undefined);
          return c.json({ entry: profile, profile });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.put('/api/coordination/catalog/:id', async (c) => {
        const id = c.req.param('id');
        const rawBody = await parseJsonBody(c, upsertCatalogSchema);
        const before = await runBeforeHook(
          hooks,
          'coord.beforeCatalogUpsert',
          { id, body: rawBody as Record<string, unknown> },
          { status: 403, code: 'UNAUTHORISED', reason: 'catalog upsert rejected by hook' },
        );
        const reparsed = v.safeParse(upsertCatalogSchema, before.body);
        if (!reparsed.success) {
          throw new HttpError(400, 'INVALID_BODY', 'hook modified catalog body into an invalid shape');
        }
        const body = reparsed.output;
        try {
          const entry = await service.catalog.upsert(
            {
              id,
              title: body.title ?? id,
              adapterId: body.adapterId,
              model: body.model,
              costTier: body.costTier ?? 'standard',
              capabilities: body.capabilities ?? [],
              goodFor: body.goodFor,
              ...(body.avoidFor !== undefined ? { avoidFor: body.avoidFor } : {}),
              ...(body.effort !== undefined ? { effort: body.effort } : {}),
              ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
              priority: body.priority ?? 0,
              enabled: body.enabled ?? true,
            },
            {
              ...(body.scope !== undefined ? { scope: body.scope } : {}),
              ...(body.cwd !== undefined ? { cwd: body.cwd } : {}),
            },
          );
          const after = await runAfterHook(hooks, 'coord.afterCatalogUpsert', { entry });
          return c.json({ entry: after.entry });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.delete('/api/coordination/catalog/:id', async (c) => {
        const id = c.req.param('id');
        const scope = c.req.query('scope');
        const cwd = c.req.query('cwd');
        await runBeforeHook(
          hooks,
          'coord.beforeCatalogRemove',
          {
            id,
            ...(scope !== undefined ? { scope } : {}),
            ...(cwd !== undefined ? { cwd } : {}),
          },
          { status: 403, code: 'UNAUTHORISED', reason: 'catalog removal rejected by hook' },
        );
        try {
          const removed = await service.catalog.remove(id, {
            ...(scope === 'user' || scope === 'workspace' || scope === 'db' ? { scope } : {}),
            ...(cwd !== undefined ? { cwd } : {}),
          });
          const after = await runAfterHook(hooks, 'coord.afterCatalogRemove', { id, removed });
          return c.json({ removed: after.removed });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.get('/api/coordination/participants', async (c) => {
        const q = parseQuery(c, participantsQuerySchema);
        const parentIdFilter =
          q.parentId !== undefined
            ? { parentId: q.parentId === 'null' ? null : (q.parentId as ParticipantId) }
            : {};
        const participants = await service.participants.list({
          ...(q.rootId !== undefined ? { rootId: q.rootId as ParticipantId } : {}),
          ...parentIdFilter,
          ...(q.role !== undefined ? { role: q.role } : {}),
          ...(q.state !== undefined ? { state: q.state as ParticipantState } : {}),
        });
        return c.json({ participants });
      });

      app.get('/api/coordination/participants/:id', async (c) => {
        const id = c.req.param('id') as ParticipantId;
        const participant = await service.participants.get(id);
        if (!participant) {
          throw new HttpError(404, 'PARTICIPANT_NOT_FOUND', `no participant '${id}'`);
        }
        const workspace =
          participant.workspace ?? service.store.getWorkspaceByParticipant(participant.id) ?? null;
        const pendingMessages = await service.mailbox.inbox({
          to: participant.address,
          rootId: participant.rootId,
          status: ['pending', 'delivered'],
        });
        return c.json({ participant, workspace, pendingMessages });
      });

      app.get('/api/coordination/participants/:id/diff', async (c) => {
        const id = c.req.param('id') as ParticipantId;
        const statParam = c.req.query('stat');
        const stat = statParam === undefined ? true : statParam === '1' || statParam === 'true';
        try {
          const participant = await service.participants.get(id);
          if (!participant) {
            throw new HttpError(404, 'PARTICIPANT_NOT_FOUND', `no participant '${id}'`);
          }
          const lease =
            participant.workspace ?? service.store.getWorkspaceByParticipant(participant.id) ?? null;
          if (!lease) {
            throw new CoordError(
              'WORKTREE_UNAVAILABLE',
              `participant '${participant.id}' has no isolated workspace`,
            );
          }
          const diffResult = await service.workspace.diff(lease, { stat });
          return c.json({
            worktreePath: lease.worktreePath,
            branch: lease.branch,
            baseCommit: lease.baseCommit,
            stat: diffResult.stat,
            patch: diffResult.patch,
            untracked: diffResult.untracked,
          });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.get('/api/coordination/runs', async (c) => {
        const q = parseQuery(c, runsQuerySchema);
        const limit = q.limit !== undefined ? Number(q.limit) : undefined;
        const runs = await service.runs.list({
          ...(q.cwd !== undefined ? { cwd: q.cwd } : {}),
          ...(q.kind !== undefined ? { kind: q.kind } : {}),
          ...(q.state !== undefined ? { state: q.state as CoordRunState } : {}),
          ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        });
        return c.json({ runs });
      });

      app.post('/api/coordination/runs', async (c) => {
        const body = await parseJsonBody(c, createRunSchema);
        try {
          const run = await service.runs.create({
            cwd: body.cwd,
            ...(body.id !== undefined ? { id: body.id as ParticipantId } : {}),
            ...(body.originSessionId !== undefined ? { originSessionId: body.originSessionId } : {}),
            ...(body.kind !== undefined ? { kind: body.kind } : {}),
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.deadlineAt !== undefined ? { deadlineAt: body.deadlineAt } : {}),
            ...(body.meta !== undefined ? { meta: body.meta } : {}),
          });
          return c.json({ run }, 201);
        } catch (error) {
          toHttpError(error);
        }
      });

      app.get('/api/coordination/runs/:rootId', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const run = service.store.getRun(rootId);
        const rootParticipant = service.store.getParticipant(rootId);
        if (run === null && rootParticipant === null) {
          throw new HttpError(404, 'PARTICIPANT_NOT_FOUND', `no coordination run '${rootId}'`);
        }
        return c.json(await buildRunSnapshot(service, rootId, run?.originSessionId ?? null));
      });

      app.patch('/api/coordination/runs/:rootId', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const body = await parseJsonBody(c, updateRunSchema);
        try {
          const run = await service.runs.update(rootId, {
            ...(body.kind !== undefined ? { kind: body.kind } : {}),
            ...(body.title !== undefined ? { title: body.title } : {}),
            ...(body.state !== undefined ? { state: body.state as CoordRunState } : {}),
            ...(body.deadlineAt !== undefined ? { deadlineAt: body.deadlineAt } : {}),
            ...(body.meta !== undefined ? { meta: body.meta } : {}),
          });
          return c.json({ run });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.post('/api/coordination/runs/:rootId/close', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const body = await parseJsonBody(c, closeRunSchema);
        try {
          const run = await service.runs.close(
            rootId,
            (body.state ?? 'completed') as Exclude<CoordRunState, 'active'>,
            {
              ...(body.cancelActive !== undefined ? { cancelActive: body.cancelActive } : {}),
              ...(body.reason !== undefined ? { reason: body.reason } : {}),
            },
          );
          return c.json({ run });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.post('/api/coordination/runs/:rootId/events', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const body = await parseJsonBody(c, appendRecipeEventSchema);
        if (!body.type.startsWith(RECIPE_EVENT_PREFIX)) {
          throw new HttpError(
            400,
            'INVALID_STATE',
            `recipe events must use the '${RECIPE_EVENT_PREFIX}*' prefix`,
          );
        }
        try {
          const event = await service.journal.append({
            type: body.type,
            rootId,
            ...(body.subjectId !== undefined ? { subjectId: body.subjectId } : {}),
            ...(body.data !== undefined ? { data: body.data } : {}),
          });
          return c.json({ event }, 201);
        } catch (error) {
          toHttpError(error);
        }
      });

      app.get('/api/coordination/sessions/:sessionId/run', async (c) => {
        const sessionId = c.req.param('sessionId');
        const selfParticipant = service.store.getParticipantBySessionId(sessionId);
        if (selfParticipant === null) {
          return c.json({
            sessionId,
            rootId: null,
            selfParticipant: null,
            participants: [],
            messages: [],
            stateEntries: [],
            events: [],
            headSeq: 0,
            truncated: false,
            pendingAnswerCount: 0,
          });
        }
        return c.json(await buildRunSnapshot(service, selfParticipant.rootId, sessionId));
      });

      app.get('/api/coordination/runs/:rootId/state', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const prefix = c.req.query('prefix');
        const limitRaw = c.req.query('limit');
        const limit = limitRaw !== undefined ? Number(limitRaw) : undefined;
        const entries = await service.state.list(rootId, {
          ...(prefix !== undefined ? { prefix } : {}),
          ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        });
        return c.json({ entries });
      });

      app.get('/api/coordination/runs/:rootId/state/:key', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const key = c.req.param('key');
        try {
          const entry = await service.state.get(rootId, key);
          return c.json({ entry });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.put('/api/coordination/runs/:rootId/state/:key', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const key = c.req.param('key');
        const body = await parseJsonBody(c, putStateSchema);
        try {
          const entry = await service.state.put(rootId, key, body.value, {
            ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
            ...(body.updatedBy !== undefined ? { updatedBy: body.updatedBy } : {}),
          });
          return c.json({ entry });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.delete('/api/coordination/runs/:rootId/state/:key', async (c) => {
        const rootId = c.req.param('rootId') as ParticipantId;
        const key = c.req.param('key');
        const expectedVersionRaw = c.req.query('expectedVersion');
        const expectedVersion = expectedVersionRaw !== undefined ? Number(expectedVersionRaw) : undefined;
        const updatedBy = c.req.query('updatedBy');
        try {
          const deleted = await service.state.delete(rootId, key, {
            ...(expectedVersion !== undefined && Number.isFinite(expectedVersion) ? { expectedVersion } : {}),
            ...(updatedBy !== undefined ? { updatedBy } : {}),
          });
          return c.json({ deleted });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.get('/api/coordination/journal', async (c) => {
        const q = parseQuery(c, journalQuerySchema);
        const afterSeq = q.afterSeq !== undefined ? Number(q.afterSeq) : undefined;
        const beforeSeq = q.beforeSeq !== undefined ? Number(q.beforeSeq) : undefined;
        const limit = q.limit !== undefined ? Number(q.limit) : undefined;
        const types = q.types !== undefined ? q.types.split(',').filter((t) => t !== '') : undefined;
        const result = await service.journal.read({
          ...(afterSeq !== undefined && Number.isFinite(afterSeq) ? { afterSeq } : {}),
          ...(beforeSeq !== undefined && Number.isFinite(beforeSeq) ? { beforeSeq } : {}),
          ...(q.rootId !== undefined ? { rootId: q.rootId as ParticipantId } : {}),
          ...(types !== undefined && types.length > 0 ? { types } : {}),
          ...(q.subjectId !== undefined ? { subjectId: q.subjectId } : {}),
          ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        });
        return c.json(result);
      });

      app.get('/api/coordination/messages', async (c) => {
        const q = parseQuery(c, messagesQuerySchema);
        const limit = q.limit !== undefined ? Number(q.limit) : undefined;
        const status = q.status !== undefined ? q.status.split(',').filter((s) => s !== '') : undefined;
        const messages = service.store.listMessages({
          ...(q.to !== undefined ? { to: q.to as Address } : {}),
          ...(q.rootId !== undefined ? { rootId: q.rootId as ParticipantId } : {}),
          ...(q.threadId !== undefined ? { threadId: q.threadId } : {}),
          ...(status !== undefined && status.length > 0
            ? { status: status as readonly ('pending' | 'delivered' | 'answered' | 'expired')[] }
            : {}),
          ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        });
        return c.json({ messages });
      });

      app.post('/api/coordination/messages/:id/reply', async (c) => {
        const id = c.req.param('id') as MessageId;
        const body = await parseJsonBody(c, replyBodySchema);
        const answer = body.answer ?? body.option;
        if (!answer) {
          throw new HttpError(400, 'INVALID_STATE', "missing 'answer' or 'option'");
        }
        try {
          const msg = service.store.getMessage(id);
          if (!msg) throw new CoordError('MESSAGE_NOT_FOUND', `no message '${id}'`);
          if (msg.kind === 'escalation') {
            const attentionKind = msg.meta?.['attentionKind'];
            const outcome =
              body.option !== undefined || attentionKind !== 'question'
                ? ({ type: 'selected', optionId: body.option ?? answer } as const)
                : ({ type: 'answers', values: { answer } } as const);
            await service.attention.resolve(id, outcome);
            return c.json({ message: service.store.getMessage(id) });
          }
          const reply = await service.mailbox.reply(id, {
            answer,
            ...(body.detail !== undefined ? { detail: body.detail } : {}),
          });
          return c.json({ message: reply });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.post('/api/coordination/participants/:id/cancel', async (c) => {
        const id = c.req.param('id') as ParticipantId;
        const body = await parseJsonBody(c, cancelBodySchema);
        try {
          await service.participants.cancel(id, body.reason, { cascade: body.cascade === true });
          return c.json({ participant: await service.participants.get(id) });
        } catch (error) {
          toHttpError(error);
        }
      });

      app.post('/api/coordination/participants/:id/integrate', async (c) => {
        const id = c.req.param('id') as ParticipantId;
        const body = await parseJsonBody(c, integrateBodySchema);
        try {
          const result = await service.integrateWorkspace(id, {
            strategy: body.strategy as IntegrateStrategy,
            ...(body.keepConflict !== undefined ? { keepConflict: body.keepConflict } : {}),
            ...(body.keepWorktree !== undefined ? { keepWorktree: body.keepWorktree } : {}),
            ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}),
          });
          return c.json(result);
        } catch (error) {
          toHttpError(error);
        }
      });

      app.post('/api/coordination/send', async (c) => {
        const body = await parseJsonBody(c, sendBodySchema);
        try {
          const kind = body.kind ?? 'instruction';
          const sender =
            body.fromSessionId !== undefined
              ? service.store.getParticipantBySessionId(body.fromSessionId)
              : null;

          if (isChannelAddress(body.to)) {
            const rootId = (body.rootId as ParticipantId | undefined) ?? sender?.rootId;
            if (rootId === undefined) {
              throw new HttpError(
                400,
                'INVALID_STATE',
                'rootId or fromSessionId is required when sending to a channel',
              );
            }
            const hasRun =
              service.store.getRun(rootId) !== null || service.store.getParticipant(rootId) !== null;
            if (!hasRun) {
              throw new CoordError('PARTICIPANT_NOT_FOUND', `no coordination run '${rootId}'`);
            }
            const fromAddress =
              (body.from as Address | undefined) ?? sender?.address ?? (`agent:${rootId}` as Address);
            const message = await service.mailbox.send({
              from: fromAddress,
              to: body.to as Address,
              rootId,
              kind,
              body: body.body,
              ...(body.threadId !== undefined ? { threadId: body.threadId } : {}),
              ...(body.replyToId !== undefined ? { replyToId: body.replyToId as MessageId } : {}),
              ...(body.options !== undefined ? { options: body.options } : {}),
              ...(body.meta !== undefined ? { meta: body.meta } : {}),
              ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
            });
            return c.json({ message });
          }

          const requestedRootId = body.rootId as ParticipantId | undefined;
          const target = await service.participants.resolve(body.to, requestedRootId);
          if (!target) {
            throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${body.to}'`);
          }
          const fromAddress =
            (body.from as Address | undefined) ?? sender?.address ?? (`agent:${target.rootId}` as Address);
          const message = await service.mailbox.send({
            from: fromAddress,
            to: target.address,
            rootId: target.rootId,
            kind,
            body: body.body,
            ...(body.threadId !== undefined ? { threadId: body.threadId } : {}),
            ...(body.replyToId !== undefined ? { replyToId: body.replyToId as MessageId } : {}),
            ...(body.options !== undefined ? { options: body.options } : {}),
            ...(body.meta !== undefined ? { meta: body.meta } : {}),
            ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
          });
          const shouldWake =
            body.wake !== false &&
            (kind === 'instruction' || kind === 'question') &&
            target.sessionId !== null;
          if (shouldWake) {
            if (kind === 'question') {
              await service.wakeForMessage(message);
            } else {
              await service.participants.prompt(target.id, `[message from ${fromAddress}] ${body.body}`, {
                onBusy: body.onBusy ?? 'queue',
              });
            }
          }
          return c.json({ message });
        } catch (error) {
          toHttpError(error);
        }
      });
    },
  };
}
