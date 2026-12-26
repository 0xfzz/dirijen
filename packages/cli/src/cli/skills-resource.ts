/**
 * Compatibility re-export: bundled skill resource path rules now live in
 * `@dirijen/runtime` (`src/skills/paths.ts`) next to the canonical bundled
 * assets. The CLI no longer installs skill files.
 *
 * The relative source imports keep pure path rules loadable by TLA-ts formal
 * models without pulling the runtime engine/platform Node bindings.
 */
export {
  SKILL_FILE_NAME,
  SKILL_NAMES,
  type SkillName,
} from '../../../runtime/src/skills/constants.ts';
export {
  dirnamePath,
  isContainedInDirectory,
  relativePath,
  resolvePath,
  resolveSkillSources,
  resolveSkillsSourceDir,
  type SkillSourceFile,
  type SkillsSourceOverrides,
  skillsSourceDirFromModulePath,
} from '../../../runtime/src/skills/paths.ts';
