/**
 * Request/query schemas for the `/api/coordination/*` route module.
 *
 * Kept separate from route registration so the route table stays focused on
 * handler wiring; names are part of schema-parity checks (notably
 * `coordinationMessagesQuerySchema`).
 */

import * as v from 'valibot';
import { costTierSchema } from '../schema-primitives.ts';

export const catalogQuerySchema = v.object({
  cwd: v.optional(v.string()),
  onlyReady: v.optional(v.string()),
  capability: v.optional(v.string()),
  maxCostTier: v.optional(costTierSchema),
  discover: v.optional(v.string()),
});

export const upsertCatalogSchema = v.object({
  title: v.optional(v.string()),
  adapterId: v.pipe(v.string(), v.minLength(1)),
  model: v.nullable(v.string()),
  costTier: v.optional(costTierSchema),
  capabilities: v.optional(v.array(v.string())),
  goodFor: v.pipe(v.string(), v.minLength(1)),
  avoidFor: v.optional(v.string()),
  effort: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  priority: v.optional(v.number()),
  enabled: v.optional(v.boolean()),
  scope: v.optional(v.pipe(v.string(), v.minLength(1))),
  cwd: v.optional(v.string()),
});

export const participantsQuerySchema = v.object({
  rootId: v.optional(v.string()),
  parentId: v.optional(v.string()),
  role: v.optional(v.string()),
  state: v.optional(
    v.picklist(['queued', 'running', 'waiting', 'blocked', 'completed', 'failed', 'cancelled']),
  ),
});

export const recommendCatalogSchema = v.object({
  capabilities: v.array(v.string()),
  maxCostTier: v.optional(costTierSchema),
  preferredCostTier: v.optional(costTierSchema),
  adapterId: v.optional(v.string()),
  excludeProfiles: v.optional(v.array(v.string())),
  cwd: v.optional(v.string()),
});

export const runsQuerySchema = v.object({
  cwd: v.optional(v.string()),
  kind: v.optional(v.string()),
  state: v.optional(v.picklist(['active', 'completed', 'failed', 'cancelled'])),
  limit: v.optional(v.string()),
});

export const createRunSchema = v.object({
  id: v.optional(v.string()),
  originSessionId: v.optional(v.nullable(v.string())),
  cwd: v.pipe(v.string(), v.minLength(1)),
  kind: v.optional(v.string()),
  title: v.optional(v.string()),
  deadlineAt: v.optional(v.nullable(v.number())),
  meta: v.optional(v.record(v.string(), v.unknown())),
});

export const updateRunSchema = v.object({
  kind: v.optional(v.string()),
  title: v.optional(v.string()),
  state: v.optional(v.picklist(['active', 'completed', 'failed', 'cancelled'])),
  deadlineAt: v.optional(v.nullable(v.number())),
  meta: v.optional(v.record(v.string(), v.unknown())),
});

const budgetSettingSchema = v.nullable(v.union([v.number(), v.literal('off')]));
/** A number or `off` overrides the host default for one run; `null` inherits it again. */
export const runBudgetSchema = v.strictObject({
  tokens: v.optional(budgetSettingSchema),
  costUsd: v.optional(budgetSettingSchema),
});

export const closeRunSchema = v.object({
  state: v.optional(v.picklist(['completed', 'failed', 'cancelled'])),
  cancelActive: v.optional(v.boolean()),
  reason: v.optional(v.string()),
});

export const adoptRunSchema = v.object({
  sessionId: v.pipe(v.string(), v.minLength(1)),
});

export const putStateSchema = v.object({
  value: v.unknown(),
  expectedVersion: v.optional(v.number()),
  updatedBy: v.optional(v.string()),
});

export const appendRecipeEventSchema = v.object({
  type: v.pipe(v.string(), v.minLength(1)),
  subjectId: v.optional(v.string()),
  data: v.optional(v.record(v.string(), v.unknown())),
});

export const journalQuerySchema = v.object({
  afterSeq: v.optional(v.string()),
  beforeSeq: v.optional(v.string()),
  rootId: v.optional(v.string()),
  types: v.optional(v.string()),
  subjectId: v.optional(v.string()),
  limit: v.optional(v.string()),
});

export const coordinationMessagesQuerySchema = v.object({
  to: v.optional(v.string()),
  rootId: v.optional(v.string()),
  threadId: v.optional(v.string()),
  status: v.optional(v.string()),
  limit: v.optional(v.string()),
});

export const replyBodySchema = v.object({
  answer: v.optional(v.string()),
  option: v.optional(v.string()),
  detail: v.optional(v.string()),
});

export const cancelBodySchema = v.object({
  reason: v.optional(v.string()),
  cascade: v.optional(v.boolean()),
});

export const integrateBodySchema = v.object({
  strategy: v.picklist(['merge', 'patch', 'cherry-pick', 'discard']),
  keepConflict: v.optional(v.boolean()),
  keepWorktree: v.optional(v.boolean()),
  dryRun: v.optional(v.boolean()),
});

export const sendBodySchema = v.object({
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

export const recipeScopeSchema = v.picklist(['user', 'workspace']);

export const recipeListQuerySchema = v.object({
  cwd: v.optional(v.string()),
  scope: v.optional(recipeScopeSchema),
});

export const recipeGetQuerySchema = v.object({
  cwd: v.optional(v.string()),
});

export const recipeScopeQuerySchema = v.object({
  cwd: v.optional(v.string()),
  scope: v.optional(recipeScopeSchema),
});

export const recipeReferenceInputSchema = v.object({
  path: v.pipe(v.string(), v.minLength(1)),
  content: v.string(),
});

export const upsertRecipeSchema = v.object({
  name: v.pipe(v.string(), v.minLength(1)),
  description: v.pipe(v.string(), v.minLength(1)),
  body: v.pipe(v.string(), v.minLength(1)),
  phases: v.array(v.pipe(v.string(), v.minLength(1))),
  initialPhase: v.optional(v.string()),
  version: v.optional(v.string()),
  references: v.optional(v.array(recipeReferenceInputSchema)),
  recipeData: v.optional(v.unknown()),
  viewerKind: v.optional(v.string()),
  defaultMaxCostTier: v.optional(v.picklist(['free', 'economy', 'standard', 'frontier'])),
  scope: v.optional(recipeScopeSchema),
  cwd: v.optional(v.string()),
});
