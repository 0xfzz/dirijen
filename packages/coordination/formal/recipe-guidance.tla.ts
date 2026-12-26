/**
 * DIRECT — exercises the pure recipe guardrail policy in
 * `packages/coordination/src/recipes/guidance.ts` directly: canonical recipe
 * metadata preparation, phase/version/argument validation, terminal closed
 * transitions, run update normalization, and structured corrective errors.
 *
 * State: `lastCase` selects one bounded scenario; `caseHolds` records its
 * evaluation.
 * Bounds: fixed literal recipe ids, phases, arguments, and error probes; no
 * storage, clocks, network, or filesystem reads.
 * Properties: every recipe prepares canonical recipe/version/skillDigest and
 * initial phase metadata; unknown recipes, kind/recipe conflicts, unsupported
 * versions, malformed phases, malformed meta arguments, and closed-run
 * reopening all raise `RecipeGuidanceError` carrying `nextStep`,
 * `requiredTool`, and a `skill://dirijen/...` URI; valid state meta and forward
 * phase updates are accepted; unrelated state keys pass through; run update
 * patches preserve canonical recipe metadata.
 * Exclusions: service/store persistence (`runs.create`/`state.put` wiring),
 * MCP transport mapping, skill asset loading, authority/cap/CAS checks.
 *
 * @covers packages/coordination/src/recipes/guidance.ts
 */
import {
  prepareRecipeRunMeta,
  RECIPE_GUIDANCE,
  RECIPE_GUIDANCE_IDS,
  RecipeGuidanceError,
  type RecipeGuidanceId,
  recipeGuidanceDigest,
  recipeMetaKey,
  validateRecipeRunUpdate,
  validateRecipeStatePut,
} from '../src/recipes/guidance.ts';

type CaseId =
  | 'all_recipes_initialized'
  | 'unknown_recipe_rejected'
  | 'kind_meta_conflict_rejected'
  | 'unsupported_version_rejected'
  | 'invalid_phase_rejected'
  | 'invalid_argument_rejected'
  | 'closed_transition_rejected'
  | 'valid_meta_accepted'
  | 'unrelated_state_ignored'
  | 'run_update_normalized';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

function hasGuidanceFields(error: unknown): boolean {
  if (!(error instanceof RecipeGuidanceError)) return false;
  const fields = error as unknown as {
    readonly nextStep?: unknown;
    readonly requiredTool?: unknown;
    readonly skillUri?: unknown;
  };
  return (
    typeof fields.nextStep === 'string' &&
    fields.nextStep !== '' &&
    typeof fields.requiredTool === 'string' &&
    fields.requiredTool !== '' &&
    typeof fields.skillUri === 'string' &&
    fields.skillUri.startsWith('skill://dirijen/')
  );
}

const evaluate = (id: CaseId): boolean => {
  if (id === 'all_recipes_initialized') {
    for (const recipeId of RECIPE_GUIDANCE_IDS) {
      const prepared = prepareRecipeRunMeta(recipeId, { recipe: recipeId, recipeVersion: '1' });
      if (prepared === undefined) return false;
      if (prepared.recipeId !== recipeId) return false;
      if (prepared.meta['recipe'] !== recipeId) return false;
      if (prepared.meta['recipeVersion'] !== '1') return false;
      if (prepared.stateMeta['version'] !== '1') return false;
      if (prepared.stateMeta['phase'] !== RECIPE_GUIDANCE[recipeId].initialPhase) return false;
      if (prepared.meta['skillDigest'] !== RECIPE_GUIDANCE[recipeId].skillDigest) return false;
      if (recipeGuidanceDigest(recipeId).length !== 64) return false;
      if (RECIPE_GUIDANCE[recipeId].skillUri !== `skill://dirijen/dirijen-recipe-${recipeId}/SKILL.md`)
        return false;
    }
    return prepareRecipeRunMeta('origin', { source: 'chat' }) === undefined;
  }
  if (id === 'unknown_recipe_rejected') {
    try {
      prepareRecipeRunMeta('orchestrator', { recipe: 'unknown-recipe' });
      return false;
    } catch (error) {
      return hasGuidanceFields(error);
    }
  }
  if (id === 'kind_meta_conflict_rejected') {
    try {
      prepareRecipeRunMeta('orchestrator', { recipe: 'council' });
      return false;
    } catch (error) {
      return hasGuidanceFields(error);
    }
  }
  if (id === 'unsupported_version_rejected') {
    try {
      prepareRecipeRunMeta('orchestrator', { recipe: 'orchestrator', recipeVersion: '99' });
      return false;
    } catch (error) {
      return hasGuidanceFields(error);
    }
  }
  if (id === 'invalid_phase_rejected') {
    try {
      prepareRecipeRunMeta('orchestrator', { recipe: 'orchestrator', phase: 'teleported' });
      return false;
    } catch (error) {
      return hasGuidanceFields(error);
    }
  }
  if (id === 'invalid_argument_rejected') {
    try {
      prepareRecipeRunMeta('swarm', { recipe: 'swarm', workerCount: 0 });
      return false;
    } catch (error) {
      return hasGuidanceFields(error);
    }
  }
  if (id === 'closed_transition_rejected') {
    try {
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: { recipe: 'orchestrator', version: '1', phase: 'planning' },
        existingValue: { phase: 'closed' },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      });
      return false;
    } catch (error) {
      return hasGuidanceFields(error);
    }
  }
  if (id === 'valid_meta_accepted') {
    try {
      validateRecipeStatePut({
        rootId: 'run_1',
        key: recipeMetaKey('run_1'),
        value: {
          recipe: 'orchestrator',
          version: '1',
          phase: 'planning',
          startedAt: '2026-01-01T00:00:00Z',
        },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      });
      return true;
    } catch {
      return false;
    }
  }
  if (id === 'unrelated_state_ignored') {
    try {
      validateRecipeStatePut({
        rootId: 'run_1',
        key: 'recipe:run_1:task:1',
        value: { any: 'shape' },
        runKind: 'orchestrator',
        runMeta: { recipe: 'orchestrator' },
      });
      return true;
    } catch {
      return false;
    }
  }
  if (id === 'run_update_normalized') {
    const recipeId: RecipeGuidanceId = 'council';
    const next = validateRecipeRunUpdate(
      { id: 'run_1', kind: recipeId, meta: { recipe: recipeId, recipeVersion: '1', phase: 'setup' } },
      { meta: { phase: 'rounds', rounds: 2 } },
    );
    if (next === undefined) return false;
    if (next['recipe'] !== recipeId) return false;
    if (next['recipeVersion'] !== '1') return false;
    if (next['phase'] !== 'rounds') return false;
    if (next['rounds'] !== 2) return false;
    if (next['skillDigest'] !== RECIPE_GUIDANCE[recipeId].skillDigest) return false;
    return true;
  }
  return false;
};

export const checkRecipeGuidanceCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const recipeGuidanceCasesHold = () => lastCase === 'none' || caseHolds;
