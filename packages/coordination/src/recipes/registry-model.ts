/**
 * Pure recipe model: tier vocabulary, caps, validation, and canonical skill
 * document/asset builders shared by the RecipeRegistry disk/provider store.
 */
import { sha256Hex } from '@dirijen/platform';
import { errorMessage } from '@dirijen/protocol';
import {
  assertKnownPlaceholders,
  buildSkillAsset,
  skillDigest as computeSkillDigest,
  isValidRecipeReferencePath,
  SKILL_FILE_NAME,
  type SkillAsset,
  type SkillAssetFile,
} from '@dirijen/runtime';
import type { CoordinationFsPort } from '../io-ports.ts';
import { CoordError } from '../types/primitives.ts';

export type RecipeSource = 'builtin' | 'plugin' | 'user' | 'workspace';
export type RecipeScope = 'user' | 'workspace';

export const RECIPE_ID_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
export const RECIPE_PHASE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const RECIPE_MAX_SKILL_BYTES = 64 * 1024;
export const RECIPE_MAX_SIDECAR_BYTES = 128 * 1024;
export const RECIPE_MAX_REFERENCES = 8;
export const RECIPE_MAX_PER_TIER = 64;
export const RECIPE_RESERVED_IDS = ['council', 'workflow', 'pair-review', 'map-reduce'] as const;
export const RECIPE_COST_TIERS = ['free', 'economy', 'standard', 'frontier'] as const;
export const RECIPE_DEFAULT_PHASES = ['execution', 'closed'] as const;
export const RECIPE_DEFAULT_MAX_COST_TIER = 'standard';

export const SIDECAR_FILE_NAME = 'recipe.json';
const VIEWER_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export interface CoordinationRecipeReference {
  readonly path: string;
  readonly content: string;
}

export interface CustomRecipeDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: RecipeSource;
  readonly version: string;
  readonly phases: readonly string[];
  readonly initialPhase: string;
  readonly skillName: string;
  readonly skillDigest: string;
  readonly viewerKind: string;
  readonly body: string;
  /** Full `SKILL.md` content served to the skills surface. */
  readonly skillMd: string;
  readonly references: readonly CoordinationRecipeReference[];
  readonly recipeData?: unknown;
  readonly defaultMaxCostTier?: string;
  readonly editable: boolean;
}

export type RecipeSummary = Omit<CustomRecipeDefinition, 'skillMd' | 'references' | 'recipeData'>;

export interface RecipeProviderEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly phases?: readonly string[];
  readonly initialPhase?: string;
  readonly version?: string;
  readonly references?: readonly CoordinationRecipeReference[];
  readonly recipeData?: unknown;
  readonly viewerKind?: string;
  readonly defaultMaxCostTier?: string;
}

export interface RecipeProvider {
  readonly id: string;
  list(): readonly RecipeProviderEntry[];
}

export interface RecipeUpsertSpec {
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly phases: readonly string[];
  readonly initialPhase?: string;
  readonly version?: string;
  readonly references?: readonly CoordinationRecipeReference[];
  readonly recipeData?: unknown;
  readonly viewerKind?: string;
  readonly defaultMaxCostTier?: string;
}

export interface RecipeRegistryOptions {
  readonly fs?: CoordinationFsPort;
  /** User-tier root; recipes live at `<stateDir>/recipes/<id>`. */
  readonly stateDir: string;
  /** Default workspace cwd for `workspace` tier and unresolved `cwd` lookups. */
  readonly defaultCwd?: string;
}

export function recipeSkillName(id: string): string {
  return `dirijen-recipe-${id}`;
}

export function stripFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
  return match === null ? content : content.slice(match[0].length);
}

export function normalizeSingleLine(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function formatSkillMd(input: {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly body: string;
}): string {
  const name = normalizeSingleLine(input.name) || input.id;
  const description = normalizeSingleLine(input.description) || name;
  const body = input.body.endsWith('\n') ? input.body : `${input.body}\n`;
  return [
    '---',
    `name: ${recipeSkillName(input.id)}`,
    `description: ${description}`,
    `triggers: recipe ${input.id}, ${input.id}`,
    `version: ${input.version}`,
    '---',
    '',
    `# ${name}`,
    '',
    body,
  ].join('\n');
}

export function validatePhases(
  rawPhases: unknown,
  initialPhaseRaw?: unknown,
): { phases: readonly string[]; initialPhase: string } {
  const phases = Array.isArray(rawPhases)
    ? rawPhases.map((phase) => (typeof phase === 'string' ? phase.trim() : ''))
    : [...RECIPE_DEFAULT_PHASES];
  const list = phases.length === 0 ? [...RECIPE_DEFAULT_PHASES] : phases;
  if (list.length < 2 || list.length > 12) {
    throw new CoordError('INVALID_STATE', 'recipe phases must contain 2..12 entries');
  }
  if (new Set(list).size !== list.length) {
    throw new CoordError('INVALID_STATE', 'recipe phases must be unique');
  }
  for (const phase of list) {
    if (!RECIPE_PHASE_PATTERN.test(phase)) {
      throw new CoordError('INVALID_STATE', `invalid recipe phase '${phase}'`);
    }
  }
  if (!list.includes('closed')) {
    throw new CoordError('INVALID_STATE', "recipe phases must include the terminal 'closed' phase");
  }
  const initialPhase =
    typeof initialPhaseRaw === 'string' && initialPhaseRaw.trim() !== ''
      ? initialPhaseRaw.trim()
      : (list[0] ?? 'closed');
  if (!list.includes(initialPhase)) {
    throw new CoordError('INVALID_STATE', `recipe initialPhase '${initialPhase}' must be one of its phases`);
  }
  return { phases: list, initialPhase };
}

export function validateReferences(raw: unknown): readonly CoordinationRecipeReference[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new CoordError('INVALID_STATE', 'recipe references must be an array');
  }
  if (raw.length > RECIPE_MAX_REFERENCES) {
    throw new CoordError('INVALID_STATE', `recipe supports at most ${RECIPE_MAX_REFERENCES} references`);
  }
  const seen = new Set<string>();
  const refs: CoordinationRecipeReference[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new CoordError('INVALID_STATE', 'recipe reference entries must be objects');
    }
    const record = entry as Record<string, unknown>;
    const path = typeof record['path'] === 'string' ? record['path'].trim() : '';
    const content = typeof record['content'] === 'string' ? record['content'] : '';
    if (!isValidRecipeReferencePath(path)) {
      throw new CoordError('INVALID_STATE', `invalid recipe reference path '${path}'`);
    }
    if (seen.has(path)) {
      throw new CoordError('INVALID_STATE', `duplicate recipe reference path '${path}'`);
    }
    seen.add(path);
    refs.push({ path, content });
  }
  return refs;
}

export function validateCostTier(source: RecipeSource, raw: unknown): string {
  const value = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : RECIPE_DEFAULT_MAX_COST_TIER;
  if (!(RECIPE_COST_TIERS as readonly string[]).includes(value)) {
    throw new CoordError('INVALID_STATE', `invalid defaultMaxCostTier '${value}'`);
  }
  if ((source === 'workspace' || source === 'plugin') && value === 'frontier') {
    throw new CoordError(
      'INVALID_STATE',
      `untrusted ${source} recipes cannot default to the 'frontier' cost tier`,
    );
  }
  return value;
}

export function validateViewerKind(raw: unknown): string {
  if (raw === undefined) return 'default';
  if (typeof raw !== 'string' || !VIEWER_KIND_PATTERN.test(raw.trim())) {
    throw new CoordError('INVALID_STATE', `invalid recipe viewerKind '${String(raw)}'`);
  }
  const viewerKind = raw.trim();
  return viewerKind === '' ? 'default' : viewerKind;
}

export function validateVersion(raw: unknown, fallback: string): string {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || raw.trim() === '' || raw.trim().length > 32) {
    throw new CoordError('INVALID_STATE', 'recipe version must be a non-empty string (<= 32 chars)');
  }
  return raw.trim();
}

export function validateNameAndDescription(
  id: string,
  nameRaw: unknown,
  descriptionRaw: unknown,
): { name: string; description: string } {
  const name = normalizeSingleLine(typeof nameRaw === 'string' ? nameRaw : '');
  const description = normalizeSingleLine(typeof descriptionRaw === 'string' ? descriptionRaw : '');
  if (name === '' || name.length > 80) {
    throw new CoordError('INVALID_STATE', 'recipe name must be 1..80 characters');
  }
  if (description === '' || description.length > 280) {
    throw new CoordError('INVALID_STATE', 'recipe description must be 1..280 characters');
  }
  return { name: name || id, description };
}

export function validatePlaceholders(label: string, content: string): void {
  try {
    assertKnownPlaceholders(content, label);
  } catch (error) {
    throw new CoordError('INVALID_STATE', errorMessage(error));
  }
}

export function buildDefinition(input: {
  readonly id: string;
  readonly source: RecipeSource;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly version: string;
  readonly phases: readonly string[];
  readonly initialPhase: string;
  readonly viewerKind: string;
  readonly skillMd: string;
  readonly references: readonly CoordinationRecipeReference[];
  readonly recipeData?: unknown;
  readonly defaultMaxCostTier?: string;
}): CustomRecipeDefinition {
  const files: SkillAssetFile[] = [
    {
      path: SKILL_FILE_NAME,
      content: input.skillMd,
      bytes: Buffer.byteLength(input.skillMd, 'utf8'),
      sha256: sha256Hex(input.skillMd),
    },
    ...input.references.map((ref) => ({
      path: ref.path,
      content: ref.content,
      bytes: Buffer.byteLength(ref.content, 'utf8'),
      sha256: sha256Hex(ref.content),
    })),
  ];
  const skillDigest = computeSkillDigest(files);
  return {
    id: input.id,
    name: input.name,
    description: input.description,
    source: input.source,
    version: input.version,
    phases: input.phases,
    initialPhase: input.initialPhase,
    skillName: recipeSkillName(input.id),
    skillDigest,
    viewerKind: input.viewerKind,
    body: input.body,
    skillMd: input.skillMd,
    references: input.references,
    ...(input.recipeData !== undefined ? { recipeData: input.recipeData } : {}),
    ...(input.defaultMaxCostTier !== undefined ? { defaultMaxCostTier: input.defaultMaxCostTier } : {}),
    editable: input.source === 'user' || input.source === 'workspace',
  };
}

export function toSummary(def: CustomRecipeDefinition): RecipeSummary {
  const { skillMd: _skillMd, references: _references, recipeData: _recipeData, ...rest } = def;
  return rest;
}

export function recipeAssetOf(def: CustomRecipeDefinition): SkillAsset {
  const files = [
    { path: SKILL_FILE_NAME, content: def.skillMd },
    ...def.references.map((ref) => ({ path: ref.path, content: ref.content })),
  ];
  return buildSkillAsset(def.skillName, files, {
    tier: def.source === 'builtin' ? 'builtin' : def.source,
  });
}
