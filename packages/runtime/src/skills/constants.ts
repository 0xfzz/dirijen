/**
 * Canonical built-in and dynamic recipe skill names shared by runtime asset
 * loading, CLI MCP skills serving, sync scripts, and checks.
 *
 * Kept dependency-free so registry/MCP/coordination modules can import it
 * without pulling the runtime engine.
 */
export const SKILL_FILE_NAME = 'SKILL.md';

export const BUILTIN_SKILL_NAMES = [
  'dirijen-recall',
  'dirijen-agent',
  'dirijen-participant',
  'dirijen-plugin',
  'dirijen-openui',
] as const;
export type BuiltinSkillName = (typeof BUILTIN_SKILL_NAMES)[number];

/** Built-in recipe skill slugs shipped inside the runtime asset bundle. */
export const RECIPE_SKILL_IDS = ['council', 'workflow', 'pair-review', 'map-reduce'] as const;
export type BuiltinRecipeSkillId = (typeof RECIPE_SKILL_IDS)[number];

/** Dynamic recipe slug pattern shared with the coordination RecipeRegistry. */
export const RECIPE_SKILL_ID_PATTERN = /^[a-z][a-z0-9-]{1,47}$/;
export type RecipeSkillId = string;

export const RECIPE_SKILL_NAMES = [
  'dirijen-recipe-council',
  'dirijen-recipe-workflow',
  'dirijen-recipe-pair-review',
  'dirijen-recipe-map-reduce',
] as const;

export const SKILL_NAMES = [...BUILTIN_SKILL_NAMES, ...RECIPE_SKILL_NAMES] as const;
export type SkillName = BuiltinSkillName | `dirijen-recipe-${string}`;

export function recipeSkillName(id: RecipeSkillId | string): string {
  const normalized = id.startsWith('dirijen-recipe-') ? id.slice('dirijen-recipe-'.length) : id;
  return `dirijen-recipe-${normalized}`;
}

export function recipeIdFromSkillName(name: string): RecipeSkillId | undefined {
  const prefix = 'dirijen-recipe-';
  if (!name.startsWith(prefix)) return undefined;
  const id = name.slice(prefix.length);
  return RECIPE_SKILL_ID_PATTERN.test(id) ? id : undefined;
}

export function isBuiltinSkillName(name: string): name is BuiltinSkillName {
  return (BUILTIN_SKILL_NAMES as readonly string[]).includes(name);
}

export function isRecipeSkillSlug(id: string): boolean {
  return RECIPE_SKILL_ID_PATTERN.test(id);
}

export function isSkillName(name: string): name is SkillName {
  return isBuiltinSkillName(name) || recipeIdFromSkillName(name) !== undefined;
}
