import {
  RECIPE_MENTION_ID_PATTERN,
  RECIPE_PHASE_PATTERN,
  RECIPE_RESERVED_IDS,
  type RecipeSource,
  recipeSkillNameFor,
  recipeTemplatePlaceholderIssues,
  renderRecipeMentionBlock,
} from '@dirijen/web-sdk';
import type {
  CatalogCostTier,
  CoordinationRecipeDto,
  CoordinationRecipeReferenceDto,
  RecipeScope,
} from '@dirijen/web-sdk/client';

/** Client-side mirrors of the server recipe registry caps (browser-safe, no Node Buffer). */
export const RECIPE_MAX_NAME_LENGTH = 80;
export const RECIPE_MAX_DESCRIPTION_LENGTH = 280;
export const RECIPE_MAX_VERSION_LENGTH = 32;
export const RECIPE_MAX_SKILL_BYTES = 64 * 1024;
export const RECIPE_MAX_SIDECAR_BYTES = 128 * 1024;
export const RECIPE_VIEWER_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

const RESERVED_BUILTIN_IDS: ReadonlySet<string> = new Set(RECIPE_RESERVED_IDS);
export const COST_TIER_OPTIONS: readonly CatalogCostTier[] = ['free', 'economy', 'standard', 'frontier'];
const PHASE_DEFAULT = ['execution', 'closed'] as const;

export function normalizeRecipeLine(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** True when a bundle-relative reference path is a permitted `references/<name>.md` file. */
export function isValidRecipeReferencePath(path: string): boolean {
  if (path === 'SKILL.md') return false;
  if (!path.startsWith('references/')) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return path.endsWith('.md');
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Mirrors the server's `formatSkillMd` output so the SKILL.md cap is checked before save. */
export function recipeSkillMdForDraft(draft: RecipeDraft): string {
  const id = draft.id.trim();
  const name = normalizeRecipeLine(draft.name) || id;
  const description = normalizeRecipeLine(draft.description) || name;
  const body = draft.body.endsWith('\n') ? draft.body : `${draft.body}\n`;
  return [
    '---',
    `name: ${recipeSkillNameFor(id)}`,
    `description: ${description}`,
    `triggers: recipe ${id}, ${id}`,
    `version: ${draft.version.trim()}`,
    '---',
    '',
    `# ${name}`,
    '',
    body,
  ].join('\n');
}

/** Mirrors the server's `recipe.json` sidecar so its cap is checked before save. */
export function recipeSidecarForDraft(draft: RecipeDraft): string {
  return JSON.stringify({
    kind: 'dirijen.recipe',
    schemaVersion: 1,
    data: {
      phases: draft.phases.map((phase) => phase.trim()),
      initialPhase: draft.initialPhase,
      version: draft.version.trim(),
      viewerKind: draft.viewerKind.trim(),
      defaultMaxCostTier: draft.defaultMaxCostTier,
      ...(draft.recipeData !== undefined ? { recipeData: draft.recipeData } : {}),
    },
  });
}

/** Build a valid `<id>-copy` slug within `RECIPE_MENTION_ID_PATTERN`'s 48-char cap. */
export function cloneRecipeId(sourceId: string): string {
  const normalized = sourceId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/^[^a-z]+/, '');
  for (const suffix of ['-copy', '-clone', '-c'] as const) {
    const stem = normalized.slice(0, 48 - suffix.length).replace(/-+$/, '');
    const candidate = `${stem}${suffix}`;
    if (RECIPE_MENTION_ID_PATTERN.test(candidate)) return candidate;
  }
  return 'recipe-copy';
}

export interface RecipeDraft {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly phases: readonly string[];
  readonly initialPhase: string;
  readonly version: string;
  readonly viewerKind: string;
  readonly defaultMaxCostTier: CatalogCostTier;
  readonly references: readonly CoordinationRecipeReferenceDto[];
  readonly recipeData?: unknown;
  readonly scope: RecipeScope;
}

export interface RecipeDraftValidation {
  readonly errors: readonly string[];
  readonly unknownPlaceholders: readonly string[];
}

export function emptyRecipeDraft(scope: RecipeScope = 'user'): RecipeDraft {
  return {
    id: '',
    name: '',
    description: '',
    body: '',
    phases: [...PHASE_DEFAULT],
    initialPhase: 'execution',
    version: '1',
    viewerKind: 'default',
    defaultMaxCostTier: 'standard',
    references: [],
    scope,
  };
}

export function recipeDraftFromDto(
  recipe: CoordinationRecipeDto,
  overrides: Partial<RecipeDraft> = {},
): RecipeDraft {
  return {
    id: recipe.id,
    name: recipe.name,
    description: recipe.description,
    body: recipe.body,
    phases: [...recipe.phases],
    initialPhase: recipe.initialPhase,
    version: recipe.version,
    viewerKind: recipe.viewerKind || 'default',
    defaultMaxCostTier: recipe.defaultMaxCostTier ?? 'standard',
    references: [...recipe.references],
    ...(recipe.recipeData !== undefined ? { recipeData: recipe.recipeData } : {}),
    scope: recipe.source === 'workspace' ? 'workspace' : 'user',
    ...overrides,
  };
}

/** Pure validation shared by the recipe editor and tests; mirrors server registry caps. */
export function validateRecipeDraft(draft: RecipeDraft): RecipeDraftValidation {
  const errors: string[] = [];
  const unknown = new Set<string>();
  if (!RECIPE_MENTION_ID_PATTERN.test(draft.id.trim())) {
    errors.push('Recipe id must match ^[a-z][a-z0-9-]{1,47}$.');
  } else if (RESERVED_BUILTIN_IDS.has(draft.id.trim())) {
    errors.push('Recipe id is reserved for a built-in recipe.');
  }
  const name = normalizeRecipeLine(draft.name);
  if (name === '') errors.push('Name is required.');
  else if (name.length > RECIPE_MAX_NAME_LENGTH) {
    errors.push(`Name must be at most ${RECIPE_MAX_NAME_LENGTH} characters.`);
  }
  const description = normalizeRecipeLine(draft.description);
  if (description === '') errors.push('Description is required.');
  else if (description.length > RECIPE_MAX_DESCRIPTION_LENGTH) {
    errors.push(`Description must be at most ${RECIPE_MAX_DESCRIPTION_LENGTH} characters.`);
  }
  if (draft.body.trim() === '') errors.push('Markdown body is required.');
  const version = draft.version.trim();
  if (version === '' || version.length > RECIPE_MAX_VERSION_LENGTH) {
    errors.push(`Version is required (<= ${RECIPE_MAX_VERSION_LENGTH} chars).`);
  }
  if (!RECIPE_VIEWER_KIND_PATTERN.test(draft.viewerKind.trim())) {
    errors.push('Invalid viewer kind slug.');
  }
  const phases = draft.phases.map((phase) => phase.trim());
  if (phases.length < 2 || phases.length > 12) {
    errors.push('Recipes need between 2 and 12 phases.');
  }
  const seenPhases = new Set<string>();
  for (const phase of phases) {
    if (!RECIPE_PHASE_PATTERN.test(phase)) {
      errors.push(`Invalid phase slug "${phase || '(empty)'}".`);
      continue;
    }
    if (seenPhases.has(phase)) errors.push(`Duplicate phase slug "${phase}".`);
    seenPhases.add(phase);
  }
  if (!seenPhases.has('closed')) errors.push("Phases must include 'closed'.");
  if (!seenPhases.has(draft.initialPhase)) {
    errors.push(`Initial phase "${draft.initialPhase}" is not in the phase list.`);
  }
  if (draft.references.length > 8) errors.push('At most 8 reference files are allowed.');
  const refPaths = new Set<string>();
  for (const reference of draft.references) {
    if (!isValidRecipeReferencePath(reference.path)) {
      errors.push(`Invalid reference path "${reference.path || '(empty)'}".`);
    }
    if (utf8ByteLength(reference.content) > RECIPE_MAX_SKILL_BYTES) {
      errors.push(`Reference "${reference.path || '(empty)'}" exceeds ${RECIPE_MAX_SKILL_BYTES} bytes.`);
    }
    if (refPaths.has(reference.path)) errors.push(`Duplicate reference path "${reference.path}".`);
    refPaths.add(reference.path);
    for (const key of recipeTemplatePlaceholderIssues(reference.content).unknown) unknown.add(key);
  }
  for (const key of recipeTemplatePlaceholderIssues(draft.body).unknown) unknown.add(key);
  for (const key of unknown) {
    errors.push(`Unknown template placeholder "{{${key}}}".`);
  }
  if (utf8ByteLength(recipeSkillMdForDraft(draft)) > RECIPE_MAX_SKILL_BYTES) {
    errors.push(`SKILL.md exceeds ${RECIPE_MAX_SKILL_BYTES} bytes.`);
  }
  if (utf8ByteLength(recipeSidecarForDraft(draft)) > RECIPE_MAX_SIDECAR_BYTES) {
    errors.push(`recipe.json exceeds ${RECIPE_MAX_SIDECAR_BYTES} bytes.`);
  }
  if (draft.scope === 'workspace' && draft.defaultMaxCostTier === 'frontier') {
    errors.push("Workspace recipes cannot default to the 'frontier' cost tier.");
  }
  return { errors, unknownPlaceholders: [...unknown] };
}

/** Canonical `<dirijen_recipe_mention>` preview for the current editor draft. */
export function recipeBlockPreview(
  draft: RecipeDraft,
  existing: CoordinationRecipeDto | null,
): string | undefined {
  if (!RECIPE_MENTION_ID_PATTERN.test(draft.id.trim())) return undefined;
  const phases = draft.phases.map((phase) => phase.trim()).filter((phase) => phase !== '');
  if (phases.length === 0) return undefined;
  const source: RecipeSource =
    draft.scope === 'workspace'
      ? 'workspace'
      : existing !== null &&
          existing.source !== 'workspace' &&
          existing.source !== 'plugin' &&
          existing.source !== 'builtin'
        ? existing.source
        : 'user';
  try {
    return renderRecipeMentionBlock({
      id: draft.id.trim(),
      source,
      version: draft.version.trim() || '1',
      skill: `dirijen-recipe-${draft.id.trim()}`,
      digest: existing?.skillDigest ?? 'pending',
      phases,
      ref: `recipe:${draft.id.trim()}`,
    });
  } catch {
    return undefined;
  }
}

export { sourceBadgeVariant } from '../../coordination/recipe-source-badge.ts';

export function filterRecipes(
  recipes: readonly CoordinationRecipeDto[],
  tier: 'all' | RecipeSource,
  query: string,
): CoordinationRecipeDto[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  return recipes.filter((recipe) => {
    if (tier !== 'all' && recipe.source !== tier) return false;
    if (terms.length === 0) return true;
    const haystack = [recipe.id, recipe.name, recipe.description, recipe.source, ...recipe.phases]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export function sourceScope(recipe: CoordinationRecipeDto): RecipeScope {
  return recipe.source === 'workspace' ? 'workspace' : 'user';
}
