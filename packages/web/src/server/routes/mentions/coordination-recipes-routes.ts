import { CoordError, type CoordService } from '@dirijen/coordination';
import type { ServerHookPipeline } from '@dirijen/web-sdk/server';
import type { Hono } from 'hono';
import * as v from 'valibot';
import {
  recipeListQuerySchema,
  recipeScopeQuerySchema,
  upsertRecipeSchema,
} from '../../coordination/schemas.ts';
import { HttpError } from '../../http.ts';
import { parseJsonBody, parseQuery } from '../../router.ts';
import { runAfterHook, runBeforeHook } from '../hook-seams.ts';

type RecipeDefinition = ReturnType<CoordService['recipes']['list']>[number];

function toRecipeDto(def: ReturnType<CoordService['recipes']['get']> & object) {
  const rawCost = def.defaultMaxCostTier;
  const defaultMaxCostTier =
    rawCost === 'free' || rawCost === 'economy' || rawCost === 'standard' || rawCost === 'frontier'
      ? rawCost
      : undefined;
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    source: def.source,
    version: def.version,
    phases: [...def.phases],
    initialPhase: def.initialPhase,
    skillName: def.skillName,
    skillDigest: def.skillDigest,
    viewerKind: def.viewerKind,
    body: def.body,
    references: def.references.map((reference) => ({
      path: reference.path,
      content: reference.content,
    })),
    ...(def.recipeData !== undefined ? { recipeData: def.recipeData } : {}),
    ...(defaultMaxCostTier !== undefined ? { defaultMaxCostTier } : {}),
    editable: def.editable,
  };
}

function toRecipeDtoFromSummary(def: RecipeDefinition) {
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    source: def.source,
    version: def.version,
    phases: [...def.phases],
    initialPhase: def.initialPhase,
    skillName: def.skillName,
    skillDigest: def.skillDigest,
    viewerKind: def.viewerKind,
    body: def.body,
    references: [],
    ...(def.defaultMaxCostTier === 'free' ||
    def.defaultMaxCostTier === 'economy' ||
    def.defaultMaxCostTier === 'standard' ||
    def.defaultMaxCostTier === 'frontier'
      ? { defaultMaxCostTier: def.defaultMaxCostTier }
      : {}),
    editable: def.editable,
  };
}

export function registerCoordinationRecipeRoutes(
  app: Hono,
  service: CoordService,
  hooks?: ServerHookPipeline,
): void {
  app.get('/api/coordination/recipes', async (c) => {
    const q = parseQuery(c, recipeListQuerySchema);
    const recipes = service.recipes
      .list(q.cwd)
      .filter((entry) => q.scope === undefined || entry.source === q.scope)
      .map(toRecipeDtoFromSummary);
    return c.json({ recipes });
  });

  app.get('/api/coordination/recipes/:id', async (c) => {
    const id = c.req.param('id');
    const q = parseQuery(c, recipeScopeQuerySchema);
    const def = service.recipes.get(id, q.cwd);
    if (def === undefined || (q.scope !== undefined && def.source !== q.scope)) {
      throw new HttpError(404, 'RECIPE_NOT_FOUND', `no coordination recipe '${id}'`);
    }
    return c.json({ recipe: toRecipeDto(def) });
  });

  app.put('/api/coordination/recipes/:id', async (c) => {
    const id = c.req.param('id');
    const q = parseQuery(c, recipeScopeQuerySchema);
    const rawBody = await parseJsonBody(c, upsertRecipeSchema);
    const requestedScope = rawBody.scope ?? q.scope ?? 'user';
    const requestedCwd = rawBody.cwd ?? q.cwd;
    const before = await runBeforeHook(
      hooks,
      'coord.beforeRecipeUpsert',
      {
        id,
        body: rawBody,
        scope: requestedScope,
        ...(requestedCwd !== undefined ? { cwd: requestedCwd } : {}),
      },
      { status: 403, code: 'UNAUTHORISED', reason: 'recipe upsert rejected by hook' },
    );
    const reparsed = v.safeParse(upsertRecipeSchema, before.body);
    if (!reparsed.success) {
      throw new HttpError(400, 'INVALID_BODY', 'hook modified recipe body into an invalid shape');
    }
    const body = reparsed.output;
    const scope = body.scope ?? q.scope ?? requestedScope;
    const cwd = body.cwd ?? q.cwd ?? requestedCwd;
    let def: ReturnType<CoordService['recipes']['upsert']>;
    try {
      def = service.recipes.upsert(
        id,
        {
          name: body.name,
          description: body.description,
          body: body.body,
          phases: body.phases,
          ...(body.initialPhase !== undefined ? { initialPhase: body.initialPhase } : {}),
          ...(body.version !== undefined ? { version: body.version } : {}),
          ...(body.references !== undefined ? { references: body.references } : {}),
          ...(body.recipeData !== undefined ? { recipeData: body.recipeData } : {}),
          ...(body.viewerKind !== undefined ? { viewerKind: body.viewerKind } : {}),
          ...(body.defaultMaxCostTier !== undefined ? { defaultMaxCostTier: body.defaultMaxCostTier } : {}),
        },
        scope,
        cwd,
      );
    } catch (error) {
      if (error instanceof CoordError && error.code === 'INVALID_STATE') {
        throw new HttpError(400, 'INVALID_BODY', error.message);
      }
      if (error instanceof CoordError && error.code === 'CAP_EXCEEDED') {
        throw new HttpError(400, 'INVALID_BODY', error.message);
      }
      throw error;
    }
    const after = await runAfterHook(hooks, 'coord.afterRecipeUpsert', { recipe: toRecipeDto(def) });
    return c.json({ recipe: after.recipe });
  });

  app.delete('/api/coordination/recipes/:id', async (c) => {
    const id = c.req.param('id');
    const q = parseQuery(c, recipeScopeQuerySchema);
    await runBeforeHook(
      hooks,
      'coord.beforeRecipeRemove',
      {
        id,
        scope: q.scope ?? 'user',
        ...(q.cwd !== undefined ? { cwd: q.cwd } : {}),
      },
      { status: 403, code: 'UNAUTHORISED', reason: 'recipe removal rejected by hook' },
    );
    let removed: boolean;
    try {
      removed = service.recipes.remove(id, q.scope ?? 'user', q.cwd);
    } catch (error) {
      if (error instanceof CoordError && error.code === 'INVALID_STATE') {
        throw new HttpError(400, 'INVALID_BODY', error.message);
      }
      throw error;
    }
    if (!removed) {
      throw new HttpError(404, 'RECIPE_NOT_FOUND', `no ${q.scope ?? 'user'} recipe '${id}'`);
    }
    const after = await runAfterHook(hooks, 'coord.afterRecipeRemove', { id, removed });
    return c.json({ removed: after.removed });
  });
}
