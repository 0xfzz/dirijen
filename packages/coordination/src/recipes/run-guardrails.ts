/**
 * Run-service bridge to recipe guardrails (`T-21B`): persists the canonical
 * initial `recipe:<runId>:meta` state entry and keeps it synchronized on
 * `runs.update` patches without duplicating policy logic in `runs.ts`.
 */
import type { CoordStore } from '../store.ts';
import type { CoordRun, ParticipantId, StateStorePort } from '../types.ts';
import {
  normalizeRecipeId,
  type PreparedRecipeMeta,
  RecipeGuidanceError,
  type RecipeGuidanceId,
  recipeGuidanceFor,
  recipeMetaKey,
} from './guidance.ts';

export function assertRecipeStateDeleteAllowed(store: CoordStore, rootId: ParticipantId, key: string): void {
  if (key !== recipeMetaKey(rootId)) return;
  const run = typeof store.getRun === 'function' ? store.getRun(rootId) : null;
  const recipe = normalizeRecipeId(run?.meta?.['recipe']) ?? normalizeRecipeId(run?.kind);
  if (recipe === undefined && store.getStateEntry(rootId, key) === null) return;
  const skillUri = recipe ? recipeGuidanceFor(recipe).skillUri : 'skill://dirijen/dirijen-agent/SKILL.md';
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
  const recipe = normalizeRecipeId(m['recipe']);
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
  if (typeof fallback === 'string') return fallback;
  return last;
}

function desiredStateMeta(
  recipeId: RecipeGuidanceId,
  base: Record<string, unknown>,
  patchMeta: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const spec = recipeGuidanceFor(recipeId);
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
): Promise<void> {
  if (state === undefined || !shouldSync) return;
  const recipeId = normalizeRecipeId(updated.meta?.['recipe']);
  if (recipeId === undefined) return;
  const key = recipeMetaKey(updated.id);
  const existing = await state.get(updated.id, key);
  const base = recordFromUnknown(existing?.value);
  await state.put(updated.id, key, desiredStateMeta(recipeId, base, patchMeta), {
    updatedBy: 'coordinator',
  });
}
