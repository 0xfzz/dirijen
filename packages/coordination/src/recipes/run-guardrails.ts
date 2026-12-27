/**
 * Run-service bridge to recipe guardrails (`T-21B`): persists the canonical
 * initial `recipe:<runId>:meta` state entry and keeps it synchronized on
 * `runs.update` patches without duplicating policy logic in `runs.ts`.
 */
import type { CoordStore } from '../store.ts';
import type { CoordRun, ParticipantId, StateStorePort } from '../types.ts';
import {
  BUILTIN_RECIPE_LOOKUP,
  normalizeRecipeSlug,
  type PreparedRecipeMeta,
  pinnedRecipeGuidance,
  RecipeGuidanceError,
  type RecipeGuidanceLookup,
  type RecipeGuidanceSpec,
  recipeMetaKey,
  recipeSkillUri,
  resolveRecipeLookup,
} from './guidance.ts';

export function assertRecipeStateDeleteAllowed(store: CoordStore, rootId: ParticipantId, key: string): void {
  if (key !== recipeMetaKey(rootId)) return;
  const run = typeof store.getRun === 'function' ? store.getRun(rootId) : null;
  const pinned = pinnedRecipeGuidance(run?.meta, run?.kind);
  const recipe = pinned?.id ?? normalizeRecipeSlug(run?.meta?.['recipe']);
  if (recipe === undefined && store.getStateEntry(rootId, key) === null) return;
  const skillUri = recipe ? recipeSkillUri(recipe) : 'skill://dirijen/dirijen-agent/SKILL.md';
  throw new RecipeGuidanceError(`recipe metadata key '${key}' cannot be deleted`, {
    nextStep: `Update '${key}' via agent_state({ action: "put", ... }) instead of deleting it.`,
    requiredTool: 'agent_state',
    skillUri,
  });
}

export async function emitRecipeStepEvent(
  journal: {
    append(event: {
      type: string;
      rootId: ParticipantId;
      subjectId: string;
      data: Record<string, unknown>;
    }): Promise<unknown>;
  },
  rootId: ParticipantId,
  key: string,
  value: unknown,
  entryVersion: number,
): Promise<void> {
  if (key !== recipeMetaKey(rootId) || !value || typeof value !== 'object') return;
  const m = value as Record<string, unknown>;
  const recipe = normalizeRecipeSlug(m['recipe']);
  if (recipe === undefined) return;
  await journal.append({
    type: 'recipe.step.updated',
    rootId,
    subjectId: key,
    data: {
      recipe,
      version: entryVersion,
      ...(typeof m['version'] === 'string' ? { recipeVersion: m['version'] } : {}),
      ...(typeof m['skillDigest'] === 'string' ? { skillDigest: m['skillDigest'] } : {}),
      ...(typeof m['phase'] === 'string' ? { phase: m['phase'] } : {}),
    },
  });
}

export async function persistPreparedRecipeState(
  state: StateStorePort | undefined,
  run: CoordRun,
  prepared: PreparedRecipeMeta,
): Promise<void> {
  if (state === undefined) return;
  await state.put(run.id, recipeMetaKey(run.id), prepared.stateMeta, {
    updatedBy: 'coordinator',
  });
}

function recordFromUnknown(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function pickString(primary: unknown, fallback: unknown, last: string): string {
  if (typeof primary === 'string' && primary.trim() !== '') return primary;
  if (typeof fallback === 'string' && fallback.trim() !== '') return fallback;
  return last;
}

function desiredStateMeta(
  recipeId: string,
  spec: RecipeGuidanceSpec,
  base: Record<string, unknown>,
  patchMeta: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const version = pickString(
    patchMeta?.['recipeVersion'],
    patchMeta?.['version'] ?? base['version'],
    spec.version,
  );
  const digest = pickString(patchMeta?.['skillDigest'], base['skillDigest'], spec.skillDigest);
  const phase = pickString(patchMeta?.['phase'], base['phase'], spec.initialPhase);
  return {
    ...base,
    ...(patchMeta ?? {}),
    recipe: recipeId,
    version,
    skillDigest: digest,
    phase,
  };
}

export async function syncRecipeStateAfterUpdate(
  state: StateStorePort | undefined,
  updated: CoordRun,
  patchMeta: Readonly<Record<string, unknown>> | undefined,
  shouldSync: boolean,
  lookup: RecipeGuidanceLookup | ((cwd: string) => RecipeGuidanceLookup) = BUILTIN_RECIPE_LOOKUP,
): Promise<void> {
  if (state === undefined || !shouldSync) return;
  const spec = pinnedRecipeGuidance(updated.meta, updated.kind, resolveRecipeLookup(lookup, updated.cwd));
  if (spec === undefined) return;
  const recipeId = spec.id;
  const key = recipeMetaKey(updated.id);
  const existing = await state.get(updated.id, key);
  const base = recordFromUnknown(existing?.value);
  await state.put(updated.id, key, desiredStateMeta(recipeId, spec, base, patchMeta), {
    updatedBy: 'coordinator',
  });
}
