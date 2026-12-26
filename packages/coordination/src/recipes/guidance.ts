/**
 * Recipe-aware server guardrails (T-21B).
 *
 * Pure, dependency-free policy shared by run envelopes, state writes, and MCP
 * error mapping. It validates recipe ids, versions, phases, and structured
 * meta arguments; persists canonical recipe metadata in run envelopes and
 * `recipe:<runId>:meta`; and returns corrective errors carrying `nextStep`,
 * `requiredTool`, and `skillUri` so MCP `isError` payloads can self-correct.
 * Authority, caps, catalog, CAS, worktrees, and deadlines remain enforced by
 * their deterministic primitives — guidance never grants privilege.
 */
import { CoordError } from '../types/primitives.ts';

export const RECIPE_GUIDANCE_IDS = [
  'orchestrator',
  'council',
  'workflow',
  'pair-review',
  'swarm',
  'map-reduce',
] as const;
export type RecipeGuidanceId = (typeof RECIPE_GUIDANCE_IDS)[number];

export const RECIPE_GUIDANCE_VERSION = '1';

export interface RecipeGuidanceSpec {
  readonly id: RecipeGuidanceId;
  readonly version: string;
  readonly skillName: string;
  readonly skillUri: string;
  readonly initialPhase: string;
  readonly phases: readonly string[];
  /** Deterministic digest of the canonical recipe guidance identity/spec. */
  readonly skillDigest: string;
}

const PHASES: Readonly<Record<RecipeGuidanceId, readonly string[]>> = {
  orchestrator: ['planning', 'spawning', 'awaiting_workers', 'reviewing', 'integrating', 'closed'],
  council: ['setup', 'spawning', 'rounds', 'synthesis', 'closed'],
  workflow: ['planning', 'running', 'integrating', 'closed'],
  'pair-review': ['setup', 'coding', 'reviewing', 'revising', 'integrating', 'closed'],
  swarm: ['seeding', 'spawning', 'running', 'reconciling', 'closed'],
  'map-reduce': ['planning', 'spawning', 'running', 'reducing', 'closed'],
};

function fnv1a32(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Deterministic 64-hex guidance digest (no Node/crypto imports; TLA-loadable). */
export function recipeGuidanceDigest(id: RecipeGuidanceId): string {
  const spec = `${id}:${RECIPE_GUIDANCE_VERSION}:${PHASES[id].join('|')}`;
  const seeds = [
    0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5,
  ];
  return seeds.map((seed) => fnv1a32(`${spec}:${seed.toString(16)}`, seed)).join('');
}

function buildSpec(id: RecipeGuidanceId): RecipeGuidanceSpec {
  const phases = PHASES[id];
  return {
    id,
    version: RECIPE_GUIDANCE_VERSION,
    skillName: `dirijen-recipe-${id}`,
    skillUri: `skill://dirijen/dirijen-recipe-${id}/SKILL.md`,
    initialPhase: phases[0] ?? 'planning',
    phases,
    skillDigest: recipeGuidanceDigest(id),
  };
}

export const RECIPE_GUIDANCE: Readonly<Record<RecipeGuidanceId, RecipeGuidanceSpec>> = {
  orchestrator: buildSpec('orchestrator'),
  council: buildSpec('council'),
  workflow: buildSpec('workflow'),
  'pair-review': buildSpec('pair-review'),
  swarm: buildSpec('swarm'),
  'map-reduce': buildSpec('map-reduce'),
};

export function recipeMetaKey(runId: string): string {
  return `recipe:${runId}:meta`;
}

export function normalizeRecipeId(raw: unknown): RecipeGuidanceId | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const bare = trimmed.startsWith('dirijen-recipe-') ? trimmed.slice('dirijen-recipe-'.length) : trimmed;
  return (RECIPE_GUIDANCE_IDS as readonly string[]).includes(bare) ? (bare as RecipeGuidanceId) : undefined;
}

export function recipeGuidanceFor(id: RecipeGuidanceId): RecipeGuidanceSpec {
  return RECIPE_GUIDANCE[id];
}

export interface RecipeGuidanceErrorFields {
  readonly nextStep: string;
  readonly requiredTool: string;
  readonly skillUri: string;
}

/** Structured corrective failure; `mapErrorToMcp` forwards these fields. */
export class RecipeGuidanceError extends CoordError {
  readonly nextStep: string;
  readonly requiredTool: string;
  readonly skillUri: string;

  constructor(
    message: string,
    guidance: RecipeGuidanceErrorFields,
    code: CoordError['code'] = 'INVALID_STATE',
  ) {
    super(code, message, guidance.nextStep);
    this.name = 'RecipeGuidanceError';
    this.nextStep = guidance.nextStep;
    this.requiredTool = guidance.requiredTool;
    this.skillUri = guidance.skillUri;
  }
}

function isMetaRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownRecipeMessage(raw: string): string {
  return `unknown recipe '${raw}'; allowed recipes: ${RECIPE_GUIDANCE_IDS.join(', ')}`;
}

function invalidPhaseMessage(id: RecipeGuidanceId, phase: unknown): string {
  const spec = RECIPE_GUIDANCE[id];
  return `invalid phase '${String(phase)}' for recipe '${id}'; allowed phases: ${spec.phases.join(', ')}`;
}

function phaseGuidance(id: RecipeGuidanceId): RecipeGuidanceErrorFields {
  const spec = RECIPE_GUIDANCE[id];
  return {
    nextStep: `Use agent_state({ action: "put", key: "${recipeMetaKey('<rootId>')}", value: { recipe: "${id}", version: "${spec.version}", phase: "${spec.initialPhase}", ... } }) with one of: ${spec.phases.join(', ')}.`,
    requiredTool: 'agent_state',
    skillUri: spec.skillUri,
  };
}

function recipeGuidanceForMetaError(id: RecipeGuidanceId): RecipeGuidanceErrorFields {
  const spec = RECIPE_GUIDANCE[id];
  return {
    nextStep: `Call agent_run({ action: "get" }) to inspect the run, then update meta with recipe: "${id}", recipeVersion: "${spec.version}", skillDigest, and an allowed phase (${spec.phases.join(', ')}).`,
    requiredTool: 'agent_run',
    skillUri: spec.skillUri,
  };
}

function resolveExplicitRecipe(raw: unknown): RecipeGuidanceId | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const normalized = normalizeRecipeId(raw);
  if (normalized !== undefined) return normalized;
  throw new RecipeGuidanceError(unknownRecipeMessage(raw.trim()), {
    nextStep: `Call agent_guide({ role: "coordinator" }) or skill_load({ name: "dirijen-recipe-<recipe>" }) and choose one of: ${RECIPE_GUIDANCE_IDS.join(', ')}.`,
    requiredTool: 'agent_guide',
    skillUri: 'skill://dirijen/dirijen-agent/SKILL.md',
  });
}

function kindMayBeRecipe(kind: unknown): string | undefined {
  if (typeof kind !== 'string') return undefined;
  const trimmed = kind.trim();
  if (trimmed === '') return undefined;
  if (
    normalizeRecipeId(trimmed) !== undefined ||
    trimmed.startsWith('dirijen-recipe-') ||
    (RECIPE_GUIDANCE_IDS as readonly string[]).includes(trimmed)
  ) {
    return trimmed;
  }
  return undefined;
}

export interface PreparedRecipeMeta {
  readonly recipeId: RecipeGuidanceId;
  readonly guidance: RecipeGuidanceSpec;
  /** Normalized run envelope meta persisted in coord_runs.meta. */
  readonly meta: Readonly<Record<string, unknown>>;
  /** Initial value persisted at `recipe:<runId>:meta`. */
  readonly stateMeta: Readonly<Record<string, unknown>>;
}

function closedRunError(recipe: RecipeGuidanceId, message: string): RecipeGuidanceError {
  return new RecipeGuidanceError(message, {
    nextStep: `Treat the run as closed: report outcomes and start a new run with agent_run({ action: "create", kind: "${recipe}", ... }).`,
    requiredTool: 'agent_run',
    skillUri: RECIPE_GUIDANCE[recipe].skillUri,
  });
}

function validatePhaseValue(id: RecipeGuidanceId, rawPhase: unknown, priorPhase?: unknown): string {
  const spec = RECIPE_GUIDANCE[id];
  if (rawPhase === undefined) {
    if (typeof priorPhase === 'string' && priorPhase !== '') return priorPhase;
    throw new RecipeGuidanceError(`recipe '${id}' state meta requires a phase`, phaseGuidance(id));
  }
  if (typeof rawPhase !== 'string' || !spec.phases.includes(rawPhase)) {
    throw new RecipeGuidanceError(invalidPhaseMessage(id, rawPhase), phaseGuidance(id));
  }
  if (priorPhase === 'closed' && rawPhase !== 'closed') {
    throw closedRunError(id, `recipe '${id}' run is closed and cannot transition to phase '${rawPhase}'`);
  }
  return rawPhase;
}

function validateVersionValue(id: RecipeGuidanceId, raw: unknown): string {
  const spec = RECIPE_GUIDANCE[id];
  if (raw === undefined) return spec.version;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new RecipeGuidanceError(`recipe '${id}' version must be a non-empty string`, {
      nextStep: `Reload the current recipe skill with skill_load({ name: "${spec.skillName}" }) and recreate/update with recipeVersion: "${spec.version}".`,
      requiredTool: 'skill_load',
      skillUri: spec.skillUri,
    });
  }
  if (raw.trim() !== spec.version) {
    throw new RecipeGuidanceError(
      `unsupported recipe version '${raw.trim()}' for recipe '${id}' (supported: ${spec.version})`,
      {
        nextStep: `Reload the current recipe skill with skill_load({ name: "${spec.skillName}" }) and use recipeVersion: "${spec.version}".`,
        requiredTool: 'skill_load',
        skillUri: spec.skillUri,
      },
    );
  }
  return spec.version;
}

function metaGuidanceError(id: RecipeGuidanceId, message: string, nextStep: string): RecipeGuidanceError {
  return new RecipeGuidanceError(message, {
    nextStep,
    requiredTool: 'agent_state',
    skillUri: RECIPE_GUIDANCE[id].skillUri,
  });
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function validateNumericMeta(id: RecipeGuidanceId, meta: Readonly<Record<string, unknown>>): void {
  for (const key of ['rounds', 'maxRounds', 'shardCount', 'workerCount', 'taskCount'] as const) {
    const value = meta[key];
    if (value === undefined) continue;
    if (!isPositiveInteger(value)) {
      throw metaGuidanceError(
        id,
        `recipe '${id}' meta.${key} must be a positive integer`,
        `Update recipe meta with a positive integer ${key} using agent_state({ action: "put", key: "${recipeMetaKey('<rootId>')}", ... }).`,
      );
    }
  }
  const roundsRun = meta['roundsRun'];
  if (
    roundsRun !== undefined &&
    !(typeof roundsRun === 'number' && Number.isInteger(roundsRun) && roundsRun >= 0)
  ) {
    throw metaGuidanceError(
      id,
      `recipe '${id}' meta.roundsRun must be a non-negative integer`,
      'Record the completed rounds count as a non-negative integer in recipe meta.',
    );
  }
}

function validateStringMeta(id: RecipeGuidanceId, meta: Readonly<Record<string, unknown>>): void {
  for (const key of ['channel', 'threadId', 'topic', 'task'] as const) {
    const value = meta[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      throw metaGuidanceError(
        id,
        `recipe '${id}' meta.${key} must be a non-empty string`,
        `Pass a non-empty string for ${key} in recipe meta.`,
      );
    }
  }
}

function validateTimeMeta(id: RecipeGuidanceId, meta: Readonly<Record<string, unknown>>): void {
  const deadlineAt = meta['deadlineAt'];
  if (deadlineAt !== undefined && (typeof deadlineAt !== 'number' || !Number.isFinite(deadlineAt))) {
    throw metaGuidanceError(
      id,
      `recipe '${id}' meta.deadlineAt must be an epoch-millisecond number`,
      'Pass deadlineAt as a finite epoch-millisecond number.',
    );
  }
  const startedAt = meta['startedAt'];
  const validStarted =
    typeof startedAt === 'string' || (typeof startedAt === 'number' && Number.isFinite(startedAt));
  if (startedAt !== undefined && !validStarted) {
    throw metaGuidanceError(
      id,
      `recipe '${id}' meta.startedAt must be an ISO date string or epoch number`,
      'Set startedAt to an ISO date string (or epoch milliseconds).',
    );
  }
}

function validateMetaArguments(id: RecipeGuidanceId, meta: Readonly<Record<string, unknown>>): void {
  validateNumericMeta(id, meta);
  validateStringMeta(id, meta);
  validateTimeMeta(id, meta);
}

/** Resolve and normalize recipe metadata for `runs.create`/`agent_run create`. */
export function prepareRecipeRunMeta(
  kind: string | undefined,
  meta: Readonly<Record<string, unknown>> | undefined,
): PreparedRecipeMeta | undefined {
  const metaRecipeRaw = meta?.['recipe'];
  const metaRecipe = metaRecipeRaw !== undefined ? resolveExplicitRecipe(metaRecipeRaw) : undefined;
  const kindRaw = kindMayBeRecipe(kind);
  const kindRecipe = kindRaw !== undefined ? resolveExplicitRecipe(kindRaw) : undefined;
  if (metaRecipe !== undefined && kindRecipe !== undefined && metaRecipe !== kindRecipe) {
    const spec = RECIPE_GUIDANCE[kindRecipe];
    throw new RecipeGuidanceError(`run kind '${kindRecipe}' conflicts with meta.recipe '${metaRecipe}'`, {
      nextStep: `Use one recipe id for both kind and meta.recipe (for example kind: "${kindRecipe}", meta.recipe: "${kindRecipe}").`,
      requiredTool: 'agent_run',
      skillUri: spec.skillUri,
    });
  }
  const id = metaRecipe ?? kindRecipe;
  if (id === undefined) return undefined;
  const spec = RECIPE_GUIDANCE[id];
  if (meta !== undefined && !isMetaRecord(meta)) {
    throw new RecipeGuidanceError(`recipe '${id}' meta must be an object`, recipeGuidanceForMetaError(id));
  }
  const safeMeta = meta ?? {};
  const version = validateVersionValue(id, safeMeta['recipeVersion'] ?? safeMeta['version']);
  const phase =
    safeMeta['phase'] !== undefined ? validatePhaseValue(id, safeMeta['phase']) : spec.initialPhase;
  validateMetaArguments(id, safeMeta);
  const digest =
    typeof safeMeta['skillDigest'] === 'string' && safeMeta['skillDigest'].trim() !== ''
      ? safeMeta['skillDigest'].trim()
      : spec.skillDigest;
  const normalizedMeta: Readonly<Record<string, unknown>> = {
    ...safeMeta,
    recipe: id,
    recipeVersion: version,
    skillDigest: digest,
  };
  const stateMeta: Readonly<Record<string, unknown>> = {
    ...safeMeta,
    recipe: id,
    version,
    skillDigest: digest,
    phase,
  };
  return { recipeId: id, guidance: spec, meta: normalizedMeta, stateMeta };
}

/** Validate a write to `recipe:<runId>:meta` against the run's recipe guidance. */
export function validateRecipeStatePut(input: {
  readonly rootId: string;
  readonly key: string;
  readonly value: unknown;
  readonly existingValue?: unknown;
  readonly runMeta?: Readonly<Record<string, unknown>>;
  readonly runKind?: string;
  readonly runState?: string;
}): void {
  if (input.key !== recipeMetaKey(input.rootId)) return;
  const runRecipeRaw = input.runMeta?.['recipe'];
  let recipe = normalizeRecipeId(runRecipeRaw) ?? normalizeRecipeId(input.runKind);
  if (recipe === undefined) {
    if (!isMetaRecord(input.value)) return;
    if (input.value['recipe'] === undefined) return;
    recipe = resolveExplicitRecipe(input.value['recipe']);
    if (recipe === undefined) return;
  }
  const spec = RECIPE_GUIDANCE[recipe];
  const isClosingWrite = isMetaRecord(input.value) && input.value['phase'] === 'closed';
  if (input.runState !== undefined && input.runState !== 'active' && !isClosingWrite) {
    throw closedRunError(
      recipe,
      `recipe '${recipe}' run is ${input.runState} and cannot update '${input.key}'`,
    );
  }
  if (!isMetaRecord(input.value)) {
    throw new RecipeGuidanceError(`recipe '${recipe}' state meta must be an object`, {
      nextStep: `Write recipe meta with agent_state({ action: "put", key: "${input.key}", value: { recipe: "${recipe}", version: "${spec.version}", phase: "${spec.initialPhase}", ... } }).`,
      requiredTool: 'agent_state',
      skillUri: spec.skillUri,
    });
  }
  const value = input.value;
  if (value['recipe'] !== undefined) {
    const valueRecipe = resolveExplicitRecipe(value['recipe']);
    if (valueRecipe !== recipe) {
      throw new RecipeGuidanceError(
        `recipe '${recipe}' state meta cannot change recipe to '${String(value['recipe'])}'`,
        phaseGuidance(recipe),
      );
    }
  }
  if (value['version'] !== undefined) {
    validateVersionValue(recipe, value['version']);
  }
  if (value['recipeVersion'] !== undefined) {
    validateVersionValue(recipe, value['recipeVersion']);
  }
  const prior = isMetaRecord(input.existingValue) ? input.existingValue['phase'] : undefined;
  const phase = validatePhaseValue(recipe, value['phase'], prior);
  validateMetaArguments(recipe, { ...value, phase });
}

/** Validate and normalize `runs.update` patches for recipe runs. */
function resolveUpdateDigest(
  id: RecipeGuidanceId,
  patchMeta: Readonly<Record<string, unknown>>,
  runMeta: Readonly<Record<string, unknown>> | undefined,
): string {
  const candidate =
    patchMeta['skillDigest'] !== undefined ? patchMeta['skillDigest'] : runMeta?.['skillDigest'];
  return typeof candidate === 'string' && candidate.trim() !== ''
    ? candidate.trim()
    : RECIPE_GUIDANCE[id].skillDigest;
}

function validateUpdateKind(currentId: RecipeGuidanceId, patchKind: string | undefined): void {
  if (patchKind === undefined) return;
  const kindRecipe = kindMayBeRecipe(patchKind);
  if (kindRecipe === undefined) return;
  const resolved = resolveExplicitRecipe(kindRecipe);
  if (resolved !== undefined && resolved !== currentId) {
    throw new RecipeGuidanceError(
      `cannot change run kind from recipe '${currentId}' to '${resolved}'`,
      recipeGuidanceForMetaError(currentId),
    );
  }
}

function mergeRecipeUpdateMeta(
  currentId: RecipeGuidanceId,
  runMeta: Readonly<Record<string, unknown>> | undefined,
  patchMeta: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!isMetaRecord(patchMeta)) {
    throw new RecipeGuidanceError(
      `recipe '${currentId}' meta patch must be an object`,
      recipeGuidanceForMetaError(currentId),
    );
  }
  if (patchMeta['recipe'] !== undefined) {
    const patchRecipe = resolveExplicitRecipe(patchMeta['recipe']);
    if (patchRecipe !== currentId) {
      throw new RecipeGuidanceError(
        `recipe '${currentId}' run cannot change meta.recipe to '${String(patchMeta['recipe'])}'`,
        recipeGuidanceForMetaError(currentId),
      );
    }
  }
  const merged: Record<string, unknown> = {
    ...(runMeta ?? {}),
    ...patchMeta,
    recipe: currentId,
  };
  const version = validateVersionValue(
    currentId,
    patchMeta['recipeVersion'] ?? patchMeta['version'] ?? runMeta?.['recipeVersion'] ?? runMeta?.['version'],
  );
  const digest = resolveUpdateDigest(currentId, patchMeta, runMeta);
  const priorPhase = typeof runMeta?.['phase'] === 'string' ? runMeta['phase'] : undefined;
  if (patchMeta['phase'] !== undefined) {
    validatePhaseValue(currentId, patchMeta['phase'], priorPhase);
  }
  validateMetaArguments(currentId, merged);
  return { ...merged, recipeVersion: version, skillDigest: digest };
}

export function validateRecipeRunUpdate(
  run: {
    readonly id: string;
    readonly kind?: string;
    readonly state?: string;
    readonly meta?: Readonly<Record<string, unknown>>;
  },
  patch: {
    readonly kind?: string;
    readonly meta?: Readonly<Record<string, unknown>>;
  },
): Readonly<Record<string, unknown>> | undefined {
  const currentId = normalizeRecipeId(run.meta?.['recipe']) ?? normalizeRecipeId(run.kind);
  if (currentId === undefined) {
    if (patch.meta === undefined && patch.kind === undefined) return patch.meta;
    return prepareRecipeRunMeta(
      patch.kind ?? run.kind,
      patch.meta !== undefined ? { ...patch.meta } : run.meta,
    )?.meta;
  }
  if (run.state !== undefined && run.state !== 'active' && patch.meta !== undefined) {
    throw closedRunError(
      currentId,
      `recipe '${currentId}' run is ${run.state} and cannot update recipe metadata`,
    );
  }
  validateUpdateKind(currentId, patch.kind);
  if (patch.meta === undefined) return undefined;
  return mergeRecipeUpdateMeta(currentId, run.meta, patch.meta);
}
