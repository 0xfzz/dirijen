/**
 * Pure built-in skill resource resolution rules (sourced by `cli/skills.ts`).
 *
 * Skills ship inside this package as `src/skills/<name>/SKILL.md`, so
 * resolution stays package-relative and never climbs to a repository checkout.
 */
import { dirname, isAbsolute, relative, resolve } from 'node:path';

/** The built-in skills `skills install` copies, in install order. */
export const SKILL_NAMES = ['dirijen-recall', 'dirijen-agent'] as const;
export type SkillName = (typeof SKILL_NAMES)[number];
export const SKILL_FILE_NAME = 'SKILL.md';

export interface SkillsSourceOverrides {
  /** Explicit directory holding skill folders (highest precedence; tests/embedding). */
  sourceDir?: string;
  /** `--resource-dir` override for the bundled skills resource directory. */
  resourceDir?: string;
}

/** True when `candidate` is strictly inside `root` (not `root` itself or an escape). */
export function isContainedInDirectory(root: string, candidate: string): boolean {
  const pathFromRoot = relative(resolve(root), resolve(candidate));
  return pathFromRoot !== '' && !pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot);
}

/**
 * Resolve the bundled skills directory from the path of the installed module
 * (`src/cli/skills-resource.ts` -> `src/skills`).
 */
export function skillsSourceDirFromModulePath(modulePath: string): string {
  return resolve(dirname(modulePath), '..', 'skills');
}

/** Choose the skill source root: `sourceDir` > `resourceDir` > bundled default. */
export function resolveSkillsSourceDir(
  defaultSourceDir: string,
  overrides: SkillsSourceOverrides = {},
): string {
  return resolve(overrides.sourceDir ?? overrides.resourceDir ?? defaultSourceDir);
}

export interface SkillSourceFile {
  readonly name: SkillName;
  readonly path: string;
}

/**
 * Build the ordered source list and reject any path that escapes the chosen
 * resource directory (defense in depth if built-in names ever change).
 */
export function resolveSkillSources(sourceRoot: string): SkillSourceFile[] {
  const root = resolve(sourceRoot);
  return SKILL_NAMES.map((name) => {
    const path = resolve(root, name, SKILL_FILE_NAME);
    if (!isContainedInDirectory(root, path)) {
      throw new Error(`built-in skill path escapes resource directory: ${path}`);
    }
    return { name, path };
  });
}
