/**
 * Composer recipe mention compilation for the prompt/steer pipeline.
 *
 * Validates `@recipe:<id>` composer references against the tier-aware
 * coordination `RecipeRegistry`, binds/promotes/rolls over the session run via
 * `prepareRecipeRun`, renders the canonical `<dirijen_recipe_mention>` block
 * with pinned phases/version/digest, and strips inline recipe tokens from prose.
 */

import { CoordError, type CoordService, type PreparedRecipeRun } from '@dirijen/coordination';
import { escapeRegex, type Session } from '@dirijen/protocol';
import {
  parsePromptReferenceWire,
  parseRecipeReferenceData,
  RECIPE_MENTION_ID_PATTERN,
  type RecipeSource,
  renderRecipeMentionBlock,
} from '@dirijen/web-sdk';
import type { ServerHookPipeline } from '@dirijen/web-sdk/server';
import { toHttpError } from '../../coordination/http-errors.ts';
import { HttpError } from '../../http.ts';
import { runBeforeHook } from '../hook-seams.ts';

export interface CompileRecipeMentionsInput {
  readonly service: CoordService;
  readonly session: Session;
  readonly references: readonly Record<string, unknown>[] | undefined;
  readonly proseText: string;
  readonly hooks?: ServerHookPipeline | undefined;
  readonly cwd?: string | undefined;
}

export interface CompiledRecipeMentions {
  readonly recipeId?: string | undefined;
  readonly mentionBlock?: string | undefined;
  readonly text: string;
  readonly syntheticText: boolean;
  readonly run?: {
    readonly runId: string;
    readonly phases: readonly string[];
    readonly initialPhase: string;
    readonly version: string;
    readonly skillDigest: string;
  };
}

function recipeTokenRegex(token: string): RegExp {
  return new RegExp(`(?<![\\w@])(?:${escapeRegex(token)})(?![\\w:-])`, 'g');
}

export async function compileRecipeMentions(
  input: CompileRecipeMentionsInput,
): Promise<CompiledRecipeMentions> {
  const recipeReferences = (input.references ?? []).filter((raw) => raw['kind'] === 'recipe');
  if (recipeReferences.length === 0) {
    return { text: input.proseText, syntheticText: false };
  }
  if (recipeReferences.length > 1) {
    throw new HttpError(
      400,
      'INVALID_BODY',
      'a prompt may mention at most one coordination recipe at a time',
    );
  }
  const raw = recipeReferences[0];
  if (raw === undefined) return { text: input.proseText, syntheticText: false };
  const reference = parsePromptReferenceWire(raw);
  const parsed = parseRecipeReferenceData(raw['data'], raw);
  if (reference === null || parsed === undefined) {
    throw new HttpError(400, 'INVALID_BODY', 'invalid recipe mention reference');
  }
  const cwd = input.cwd ?? input.session.cwd;
  const before = await runBeforeHook(
    input.hooks,
    'coord.beforeRecipeCompile',
    {
      sessionId: input.session.id,
      recipeId: parsed.recipeId,
      references: [...(input.references ?? [])],
      cwd,
    },
    { status: 409, code: 'INVALID_STATE', reason: 'recipe mention blocked by plugin hook' },
  );
  const hookRecipeId =
    typeof before.recipeId === 'string' && before.recipeId.trim() !== ''
      ? before.recipeId.trim()
      : parsed.recipeId;
  if (!RECIPE_MENTION_ID_PATTERN.test(hookRecipeId)) {
    throw new HttpError(400, 'INVALID_BODY', `invalid recipe id '${hookRecipeId}'`);
  }
  const guidance = input.service.recipes.guidanceFor(hookRecipeId, cwd);
  if (guidance === undefined) {
    throw new HttpError(404, 'RECIPE_NOT_FOUND', `unknown recipe '${hookRecipeId}'`);
  }
  let prepared: PreparedRecipeRun;
  try {
    prepared = await input.service.prepareRecipeRun(input.session.id, hookRecipeId, { cwd });
  } catch (error) {
    if (error instanceof CoordError) {
      if (error.code === 'ACTIVE_RECIPE_RUN') {
        throw new HttpError(409, 'ACTIVE_RECIPE_RUN', error.message);
      }
      if (error.code === 'INVALID_STATE') {
        throw new HttpError(400, 'INVALID_BODY', error.message);
      }
    }
    toHttpError(error);
  }
  const source = (prepared.source ?? guidance.source ?? 'user') as RecipeSource;
  const block = renderRecipeMentionBlock({
    id: hookRecipeId,
    source,
    version: prepared.version,
    skill: `dirijen-recipe-${hookRecipeId}`,
    digest: prepared.skillDigest,
    phases: prepared.phases,
    ref: `recipe:${hookRecipeId}`,
  });
  const token = reference.token.trim() || `@recipe:${hookRecipeId}`;
  const label = reference.name.trim() || hookRecipeId;
  const pattern = recipeTokenRegex(token);
  const replaced = input.proseText
    .replace(pattern, label)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  const withoutTokens = input.proseText.replace(recipeTokenRegex(token), '');
  const synthetic = withoutTokens.replace(/[\s,.;:!?-]+/g, '') === '';
  return {
    recipeId: hookRecipeId,
    mentionBlock: block === '' ? undefined : block,
    text: synthetic ? 'See recipe mention.' : replaced,
    syntheticText: synthetic,
    run: {
      runId: prepared.runId,
      phases: prepared.phases,
      initialPhase: prepared.initialPhase,
      version: prepared.version,
      skillDigest: prepared.skillDigest,
    },
  };
}
