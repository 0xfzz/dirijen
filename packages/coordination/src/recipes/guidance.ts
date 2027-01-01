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

export const RECIPE_GUIDANCE_IDS = ['council', 'workflow', 'pair-review', 'map-reduce'] as const;
export type RecipeGuidanceId = string;

export const RECIPE_SKILL_SLUG_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;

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
  readonly source?: string;
  readonly viewerKind?: string;
  readonly defaultMaxCostTier?: string;
}

export interface RecipeGuidanceLookup {
  get(id: string): RecipeGuidanceSpec | undefined;
  ids(): readonly string[];
}

/** Cwd-aware lookup resolver so workspace-tier recipes resolve per run cwd. */
export type RecipeGuidanceLookupForCwd = (cwd: string) => RecipeGuidanceLookup;

export function resolveRecipeLookup(
  lookup: RecipeGuidanceLookup | RecipeGuidanceLookupForCwd | undefined,
  cwd: string,
): RecipeGuidanceLookup | undefined {
  return typeof lookup === 'function' ? lookup(cwd) : lookup;
}

const PHASES: Readonly<Record<string, readonly string[]>> = {
  council: ['setup', 'spawning', 'rounds', 'synthesis', 'closed'],
  workflow: ['planning', 'running', 'integrating', 'closed'],
  'pair-review': ['setup', 'coding', 'reviewing', 'revising', 'integrating', 'closed'],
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
  const phases = PHASES[id] ?? [];
  const spec = `${id}:${RECIPE_GUIDANCE_VERSION}:${phases.join('|')}`;
  const seeds = [
    0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c, 0xfd7046c5,
  ];
  return seeds.map((seed) => fnv1a32(`${spec}:${seed.toString(16)}`, seed)).join('');
}

function buildSpec(id: RecipeGuidanceId): RecipeGuidanceSpec {
  const phases = PHASES[id] ?? ['closed'];
  return {
    id,
    version: RECIPE_GUIDANCE_VERSION,
    skillName: `dirijen-recipe-${id}`,
    skillUri: `skill://dirijen/dirijen-recipe-${id}/SKILL.md`,
    initialPhase: phases[0] ?? 'closed',
    phases,
    skillDigest: recipeGuidanceDigest(id),
    source: 'builtin',
    viewerKind: 'default',
  };
}

export const RECIPE_GUIDANCE: Readonly<Record<string, RecipeGuidanceSpec>> = {
  council: buildSpec('council'),
  workflow: buildSpec('workflow'),
  'pair-review': buildSpec('pair-review'),
  'map-reduce': buildSpec('map-reduce'),
};

export const BUILTIN_RECIPE_LOOKUP: RecipeGuidanceLookup = {
  get: (id) => RECIPE_GUIDANCE[id],
  ids: () => RECIPE_GUIDANCE_IDS,
};

export function recipeMetaKey(runId: string): string {
  return `recipe:${runId}:meta`;
}

/** Normalize any recipe id slug (built-in or custom) without membership checks. */
export function normalizeRecipeSlug(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  const bare = trimmed.startsWith('dirijen-recipe-') ? trimmed.slice('dirijen-recipe-'.length) : trimmed;
  return RECIPE_SKILL_SLUG_PATTERN.test(bare) ? bare : undefined;
}

export function normalizeRecipeId(
  raw: unknown,
  lookup: RecipeGuidanceLookup = BUILTIN_RECIPE_LOOKUP,
): RecipeGuidanceId | undefined {
  const slug = normalizeRecipeSlug(raw);
  if (slug === undefined) return undefined;
  return lookup.get(slug) === undefined ? undefined : slug;
}

export function recipeGuidanceFor(
  id: RecipeGuidanceId,
  lookup: RecipeGuidanceLookup = BUILTIN_RECIPE_LOOKUP,
): RecipeGuidanceSpec | undefined {
  return lookup.get(id);
}

export function recipeSkillUri(id: RecipeGuidanceId): string {
  return `skill://dirijen/dirijen-recipe-${id}/SKILL.md`;
}

export interface RecipeGuidanceErrorFields {
  readonly nextStep: string;
  readonly requiredTool: string;
  readonly skillUri: string;
}

/** Structured corrective failure; `mapErrorToMcp` forwards these fields. */
export class RecipeGuidanceError extends CoordError {
  override readonly nextStep: string;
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

function unknownRecipeMessage(raw: string, lookup: RecipeGuidanceLookup): string {
  return `unknown recipe '${raw}'; allowed recipes: ${lookup.ids().join(', ')}`;
}

function invalidPhaseMessage(id: RecipeGuidanceId, phase: unknown, phases: readonly string[]): string {
  return `invalid phase '${String(phase)}' for recipe '${id}'; allowed phases: ${phases.join(', ')}`;
}

function phaseGuidance(id: RecipeGuidanceId, spec: RecipeGuidanceSpec): RecipeGuidanceErrorFields {
  return {
    nextStep: `Use agent_state({ action: "put", key: "${recipeMetaKey('<rootId>')}", value: { recipe: "${id}", version: "${spec.version}", phase: "${spec.initialPhase}", ... } }) with one of: ${spec.phases.join(', ')}.`,
    requiredTool: 'agent_state',
    skillUri: spec.skillUri,
  };
}

function recipeGuidanceForMetaError(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
): RecipeGuidanceErrorFields {
  return {
    nextStep: `Call agent_run({ action: "get" }) to inspect the run, then update meta with recipe: "${id}", recipeVersion: "${spec.version}", skillDigest, and an allowed phase (${spec.phases.join(', ')}).`,
    requiredTool: 'agent_run',
    skillUri: spec.skillUri,
  };
}

function resolveExplicitRecipe(raw: unknown, lookup: RecipeGuidanceLookup): RecipeGuidanceId | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const normalized = normalizeRecipeId(raw, lookup);
  if (normalized !== undefined) return normalized;
  throw new RecipeGuidanceError(unknownRecipeMessage(raw.trim(), lookup), {
    nextStep: `Call agent_guide({ role: "coordinator" }) or skill_load({ name: "dirijen-recipe-<recipe>" }) and choose one of: ${lookup.ids().join(', ')}.`,
    requiredTool: 'agent_guide',
    skillUri: 'skill://dirijen/dirijen-agent/SKILL.md',
  });
}

function kindMayBeRecipe(kind: unknown, lookup: RecipeGuidanceLookup): string | undefined {
  if (typeof kind !== 'string') return undefined;
  const trimmed = kind.trim();
  if (trimmed === '') return undefined;
  const slug = normalizeRecipeSlug(trimmed);
  if (slug !== undefined && (trimmed.startsWith('dirijen-recipe-') || lookup.get(slug) !== undefined)) {
    return trimmed;
  }
  return undefined;
}

/** Reconstruct the pinned guidance spec from `coord_runs.meta` for an active run. */
export function pinnedRecipeGuidance(
  runMeta: Readonly<Record<string, unknown>> | undefined,
  runKind: string | undefined,
  lookup: RecipeGuidanceLookup = BUILTIN_RECIPE_LOOKUP,
): RecipeGuidanceSpec | undefined {
  const metaId = normalizeRecipeSlug(runMeta?.['recipe']);
  const kindSlug = normalizeRecipeSlug(runKind);
  const kindId = kindSlug !== undefined && lookup.get(kindSlug) !== undefined ? kindSlug : undefined;
  const id = metaId ?? kindId;
  if (id === undefined) return undefined;
  const resolved = lookup.get(id);
  // Pinned run metadata wins over later recipe edits/deletes for an active run.
  const rawPhases = runMeta?.['recipePhases'];
  const pinnedPhases =
    Array.isArray(rawPhases) && rawPhases.every((phase) => typeof phase === 'string')
      ? (rawPhases as readonly string[])
      : undefined;
  const phases = pinnedPhases ?? resolved?.phases ?? ['closed'];
  const initialPhaseRaw = runMeta?.['recipeInitialPhase'];
  const initialPhase =
    typeof initialPhaseRaw === 'string' && phases.includes(initialPhaseRaw)
      ? initialPhaseRaw
      : resolved !== undefined && phases.includes(resolved.initialPhase)
        ? resolved.initialPhase
        : (phases[0] ?? 'closed');
  const versionRaw = runMeta?.['recipeVersion'] ?? runMeta?.['version'];
  const version =
    typeof versionRaw === 'string' && versionRaw.trim() !== ''
      ? versionRaw.trim()
      : (resolved?.version ?? '1');
  const digestRaw = runMeta?.['skillDigest'];
  const skillDigest =
    typeof digestRaw === 'string' && digestRaw.trim() !== ''
      ? digestRaw.trim()
      : (resolved?.skillDigest ?? '');
  const viewerKindRaw = runMeta?.['viewerKind'];
  const viewerKind =
    typeof viewerKindRaw === 'string' && viewerKindRaw.trim() !== ''
      ? viewerKindRaw.trim()
      : (resolved?.viewerKind ?? 'default');
  const sourceRaw = runMeta?.['recipeSource'];
  const source =
    typeof sourceRaw === 'string' && sourceRaw.trim() !== '' ? sourceRaw.trim() : resolved?.source;
  const defaultMaxCostTierRaw = runMeta?.['defaultMaxCostTier'];
  const defaultMaxCostTier =
    typeof defaultMaxCostTierRaw === 'string' && defaultMaxCostTierRaw.trim() !== ''
      ? defaultMaxCostTierRaw.trim()
      : resolved?.defaultMaxCostTier;
  return {
    id,
    version,
    skillName: `dirijen-recipe-${id}`,
    skillUri: recipeSkillUri(id),
    initialPhase,
    phases,
    skillDigest,
    ...(source !== undefined ? { source } : {}),
    viewerKind,
    ...(defaultMaxCostTier !== undefined ? { defaultMaxCostTier } : {}),
  };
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
    skillUri: recipeSkillUri(recipe),
  });
}

function validatePhaseValue(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  rawPhase: unknown,
  priorPhase?: unknown,
): string {
  const phases = spec.phases;
  if (rawPhase === undefined) {
    if (typeof priorPhase === 'string' && priorPhase !== '') return priorPhase;
    throw new RecipeGuidanceError(`recipe '${id}' state meta requires a phase`, phaseGuidance(id, spec));
  }
  if (typeof rawPhase !== 'string' || !phases.includes(rawPhase)) {
    throw new RecipeGuidanceError(invalidPhaseMessage(id, rawPhase, phases), phaseGuidance(id, spec));
  }
  if (priorPhase === 'closed' && rawPhase !== 'closed') {
    throw closedRunError(id, `recipe '${id}' run is closed and cannot transition to phase '${rawPhase}'`);
  }
  return rawPhase;
}

function validateVersionValue(id: RecipeGuidanceId, spec: RecipeGuidanceSpec, raw: unknown): string {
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

function metaGuidanceError(
  _id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  message: string,
  nextStep: string,
): RecipeGuidanceError {
  return new RecipeGuidanceError(message, {
    nextStep,
    requiredTool: 'agent_state',
    skillUri: spec.skillUri,
  });
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function validateNumericMeta(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  meta: Readonly<Record<string, unknown>>,
): void {
  for (const key of ['rounds', 'maxRounds', 'shardCount', 'workerCount', 'taskCount'] as const) {
    const value = meta[key];
    if (value === undefined) continue;
    if (!isPositiveInteger(value)) {
      throw metaGuidanceError(
        id,
        spec,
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
      spec,
      `recipe '${id}' meta.roundsRun must be a non-negative integer`,
      'Record the completed rounds count as a non-negative integer in recipe meta.',
    );
  }
}

function validateStringMeta(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  meta: Readonly<Record<string, unknown>>,
): void {
  for (const key of ['channel', 'threadId', 'topic', 'task'] as const) {
    const value = meta[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      throw metaGuidanceError(
        id,
        spec,
        `recipe '${id}' meta.${key} must be a non-empty string`,
        `Pass a non-empty string for ${key} in recipe meta.`,
      );
    }
  }
}

function validateTimeMeta(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  meta: Readonly<Record<string, unknown>>,
): void {
  const deadlineAt = meta['deadlineAt'];
  if (deadlineAt !== undefined && (typeof deadlineAt !== 'number' || !Number.isFinite(deadlineAt))) {
    throw metaGuidanceError(
      id,
      spec,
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
      spec,
      `recipe '${id}' meta.startedAt must be an ISO date string or epoch number`,
      'Set startedAt to an ISO date string (or epoch milliseconds).',
    );
  }
}

function validateMetaArguments(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  meta: Readonly<Record<string, unknown>>,
): void {
  validateNumericMeta(id, spec, meta);
  validateStringMeta(id, spec, meta);
  validateTimeMeta(id, spec, meta);
}

/** Resolve and normalize recipe metadata for `runs.create`/`agent_run create`. */
export function prepareRecipeRunMeta(
  kind: string | undefined,
  meta: Readonly<Record<string, unknown>> | undefined,
  lookup: RecipeGuidanceLookup = BUILTIN_RECIPE_LOOKUP,
): PreparedRecipeMeta | undefined {
  const metaRecipeRaw = meta?.['recipe'];
  const metaRecipe = metaRecipeRaw !== undefined ? resolveExplicitRecipe(metaRecipeRaw, lookup) : undefined;
  const kindRaw = kindMayBeRecipe(kind, lookup);
  const kindRecipe = kindRaw !== undefined ? resolveExplicitRecipe(kindRaw, lookup) : undefined;
  if (metaRecipe !== undefined && kindRecipe !== undefined && metaRecipe !== kindRecipe) {
    const spec = lookup.get(kindRecipe) ?? buildSpec(kindRecipe);
    throw new RecipeGuidanceError(`run kind '${kindRecipe}' conflicts with meta.recipe '${metaRecipe}'`, {
      nextStep: `Use one recipe id for both kind and meta.recipe (for example kind: "${kindRecipe}", meta.recipe: "${kindRecipe}").`,
      requiredTool: 'agent_run',
      skillUri: spec.skillUri,
    });
  }
  const id = metaRecipe ?? kindRecipe;
  if (id === undefined) return undefined;
  const spec = lookup.get(id);
  if (spec === undefined) return undefined;
  if (meta !== undefined && !isMetaRecord(meta)) {
    throw new RecipeGuidanceError(
      `recipe '${id}' meta must be an object`,
      recipeGuidanceForMetaError(id, spec),
    );
  }
  const safeMeta = meta ?? {};
  const version = validateVersionValue(id, spec, safeMeta['recipeVersion'] ?? safeMeta['version']);
  const phase =
    safeMeta['phase'] !== undefined ? validatePhaseValue(id, spec, safeMeta['phase']) : spec.initialPhase;
  validateMetaArguments(id, spec, safeMeta);
  const digest =
    typeof safeMeta['skillDigest'] === 'string' && safeMeta['skillDigest'].trim() !== ''
      ? safeMeta['skillDigest'].trim()
      : spec.skillDigest;
  const viewerKind =
    typeof safeMeta['viewerKind'] === 'string' && safeMeta['viewerKind'].trim() !== ''
      ? safeMeta['viewerKind'].trim()
      : (spec.viewerKind ?? 'default');
  const normalizedMeta: Readonly<Record<string, unknown>> = {
    ...safeMeta,
    recipe: id,
    recipeVersion: version,
    skillDigest: digest,
    recipePhases: [...spec.phases],
    recipeInitialPhase: spec.initialPhase,
    viewerKind,
    ...(spec.source !== undefined ? { recipeSource: spec.source } : {}),
    ...(spec.defaultMaxCostTier !== undefined ? { defaultMaxCostTier: spec.defaultMaxCostTier } : {}),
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
  readonly lookup?: RecipeGuidanceLookup;
}): void {
  if (input.key !== recipeMetaKey(input.rootId)) return;
  const lookup = input.lookup ?? BUILTIN_RECIPE_LOOKUP;
  const pinned = pinnedRecipeGuidance(input.runMeta, input.runKind, lookup);
  let recipe = pinned?.id;
  if (recipe === undefined) {
    if (!isMetaRecord(input.value)) return;
    if (input.value['recipe'] === undefined) return;
    recipe = resolveExplicitRecipe(input.value['recipe'], lookup);
    if (recipe === undefined) return;
  }
  const spec = pinned ?? lookup.get(recipe);
  if (spec === undefined) return;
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
    const valueSlug = normalizeRecipeSlug(value['recipe']);
    let valueRecipe: RecipeGuidanceId | undefined = valueSlug;
    if (valueSlug === undefined) {
      valueRecipe = resolveExplicitRecipe(value['recipe'], lookup);
    } else if (valueSlug !== recipe && lookup.get(valueSlug) === undefined) {
      valueRecipe = resolveExplicitRecipe(value['recipe'], lookup);
    }
    if (valueRecipe !== recipe) {
      throw new RecipeGuidanceError(
        `recipe '${recipe}' state meta cannot change recipe to '${String(value['recipe'])}'`,
        phaseGuidance(recipe, spec),
      );
    }
  }
  if (value['version'] !== undefined) {
    validateVersionValue(recipe, spec, value['version']);
  }
  if (value['recipeVersion'] !== undefined) {
    validateVersionValue(recipe, spec, value['recipeVersion']);
  }
  const prior = isMetaRecord(input.existingValue) ? input.existingValue['phase'] : undefined;
  const phase = validatePhaseValue(recipe, spec, value['phase'], prior);
  validateMetaArguments(recipe, spec, { ...value, phase });
}

/** Validate and normalize `runs.update` patches for recipe runs. */
function resolveUpdateDigest(
  spec: RecipeGuidanceSpec,
  patchMeta: Readonly<Record<string, unknown>>,
  runMeta: Readonly<Record<string, unknown>> | undefined,
): string {
  const candidate =
    patchMeta['skillDigest'] !== undefined ? patchMeta['skillDigest'] : runMeta?.['skillDigest'];
  return typeof candidate === 'string' && candidate.trim() !== '' ? candidate.trim() : spec.skillDigest;
}

function validateUpdateKind(
  currentId: RecipeGuidanceId,
  patchKind: string | undefined,
  lookup: RecipeGuidanceLookup,
): void {
  const slug = normalizeRecipeSlug(patchKind);
  if (slug === undefined) return;
  if (slug === currentId) return;
  const resolved = resolveExplicitRecipe(patchKind, lookup);
  if (resolved !== undefined && resolved !== currentId) {
    const spec = lookup.get(currentId) ?? buildSpec(currentId);
    throw new RecipeGuidanceError(
      `cannot change run kind from recipe '${currentId}' to '${resolved}'`,
      recipeGuidanceForMetaError(currentId, spec),
    );
  }
}

function mergeRecipeUpdateMeta(
  id: RecipeGuidanceId,
  spec: RecipeGuidanceSpec,
  runMeta: Readonly<Record<string, unknown>> | undefined,
  patchMeta: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!isMetaRecord(patchMeta)) {
    throw new RecipeGuidanceError(
      `recipe '${id}' meta patch must be an object`,
      recipeGuidanceForMetaError(id, spec),
    );
  }
  if (patchMeta['recipe'] !== undefined) {
    const patchSlug = normalizeRecipeSlug(patchMeta['recipe']);
    if (patchSlug !== undefined && patchSlug !== id && patchSlug !== undefined) {
      throw new RecipeGuidanceError(
        `recipe '${id}' run cannot change meta.recipe to '${String(patchMeta['recipe'])}'`,
        recipeGuidanceForMetaError(id, spec),
      );
    }
  }
  const merged: Record<string, unknown> = {
    ...(runMeta ?? {}),
    ...patchMeta,
    recipe: id,
    recipePhases: [...spec.phases],
    recipeInitialPhase: spec.initialPhase,
  };
  const version = validateVersionValue(
    id,
    spec,
    patchMeta['recipeVersion'] ?? patchMeta['version'] ?? runMeta?.['recipeVersion'] ?? runMeta?.['version'],
  );
  const digest = resolveUpdateDigest(spec, patchMeta, runMeta);
  const priorPhase = typeof runMeta?.['phase'] === 'string' ? runMeta['phase'] : undefined;
  if (patchMeta['phase'] !== undefined) {
    validatePhaseValue(id, spec, patchMeta['phase'], priorPhase);
  }
  validateMetaArguments(id, spec, merged);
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
  lookup: RecipeGuidanceLookup = BUILTIN_RECIPE_LOOKUP,
): Readonly<Record<string, unknown>> | undefined {
  const pinned = pinnedRecipeGuidance(run.meta, run.kind, lookup);
  const currentId = pinned?.id;
  if (currentId === undefined) {
    if (patch.meta === undefined && patch.kind === undefined) return patch.meta;
    return prepareRecipeRunMeta(
      patch.kind ?? run.kind,
      patch.meta !== undefined ? { ...patch.meta } : run.meta,
      lookup,
    )?.meta;
  }
  if (run.state !== undefined && run.state !== 'active' && patch.meta !== undefined) {
    throw closedRunError(
      currentId,
      `recipe '${currentId}' run is ${run.state} and cannot update recipe metadata`,
    );
  }
  validateUpdateKind(currentId, patch.kind, lookup);
  if (patch.meta === undefined) return undefined;
  const spec = pinned ?? lookup.get(currentId) ?? buildSpec(currentId);
  return mergeRecipeUpdateMeta(currentId, spec, run.meta, patch.meta);
}
