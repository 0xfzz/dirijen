/**
 * Canonical built-in and dynamic recipe skill names shared by runtime asset
 * loading, CLI MCP skills serving, sync scripts, and checks.
 *
 * Kept dependency-free so registry/MCP/coordination modules can import it
 * without pulling the runtime engine.
 */
export const SKILL_FILE_NAME = 'SKILL.md';

export const BUILTIN_SKILL_NAMES = ['dirijen-recall', 'dirijen-agent'] as const;
export type BuiltinSkillName = (typeof BUILTIN_SKILL_NAMES)[number];

export const RECIPE_SKILL_IDS = [
  'orchestrator',
  'council',
  'workflow',
  'pair-review',
  'swarm',
  'map-reduce',
] as const;
export type RecipeSkillId = (typeof RECIPE_SKILL_IDS)[number];

export const RECIPE_SKILL_NAMES = [
  'dirijen-recipe-orchestrator',
  'dirijen-recipe-council',
  'dirijen-recipe-workflow',
  'dirijen-recipe-pair-review',
  'dirijen-recipe-swarm',
  'dirijen-recipe-map-reduce',
] as const;
export type RecipeSkillName = (typeof RECIPE_SKILL_NAMES)[number];

export const SKILL_NAMES = [...BUILTIN_SKILL_NAMES, ...RECIPE_SKILL_NAMES] as const;
export type SkillName = (typeof SKILL_NAMES)[number];

export function recipeSkillName(id: RecipeSkillId | string): string {
  const normalized = id.startsWith('dirijen-recipe-') ? id.slice('dirijen-recipe-'.length) : id;
  return `dirijen-recipe-${normalized}`;
}

export function recipeIdFromSkillName(name: string): RecipeSkillId | undefined {
  const prefix = 'dirijen-recipe-';
  if (!name.startsWith(prefix)) return undefined;
  const id = name.slice(prefix.length);
  return (RECIPE_SKILL_IDS as readonly string[]).includes(id) ? (id as RecipeSkillId) : undefined;
}

export function isBuiltinSkillName(name: string): name is BuiltinSkillName {
  return (BUILTIN_SKILL_NAMES as readonly string[]).includes(name);
}

export function isSkillName(name: string): name is SkillName {
  return (SKILL_NAMES as readonly string[]).includes(name);
}
