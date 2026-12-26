/**
 * DIRECT — exercises the pure bundled-skill resource rules in
 * `packages/cli/src/cli/skills-resource.ts` (compatibility re-export of
 * `@dirijen/runtime` pure skill path helpers) directly: package-relative
 * resolution from installed module paths, override precedence
 * (`sourceDir` > `resourceDir` > bundled default), contained skill source
 * paths, and skill-name validity.
 *
 * State: `lastCase` selects one resolution scenario; `caseHolds` records its
 * evaluation.
 * Bounds: fixed synthetic POSIX install/repo paths and the two literal built-in
 * skill names; no filesystem or process environment reads.
 * No constraints or symmetry reductions.
 * Properties: pure module paths resolve to sibling `src/skills` for
 * installed/global/repo layouts and never to repository `.agents/skills`;
 * explicit `resourceDir` overrides the bundled default, and injected
 * `sourceDir` overrides `resourceDir`; every resolved skill source is ordered,
 * `<root>/<name>/SKILL.md`, and strictly contained in the resource root while
 * `.agents/skills` and parent/root paths are outside; skill names are unique,
 * path-segment-safe identifiers for the expected built-ins.
 * Exclusions: bundled asset loading and prompt injection in
 * `@dirijen/runtime` (covered by runtime skill formal models), filesystem
 * stat/copy behavior, `import.meta.url`/`fileURLToPath` conversion into the
 * module path, `SKILL.md` content/frontmatter, CLI flag parsing/wiring,
 * Windows path semantics.
 *
 * @covers packages/cli/src/cli/skills-resource.ts
 * @covers packages/runtime/src/skills/paths.ts
 */
import {
  isContainedInDirectory,
  resolveSkillSources,
  resolveSkillsSourceDir,
  SKILL_FILE_NAME,
  SKILL_NAMES,
  skillsSourceDirFromModulePath,
} from '../src/cli/skills-resource.ts';

type CaseId =
  | 'installed_layout_resolution'
  | 'override_precedence'
  | 'repo_layout_not_referenced'
  | 'source_paths_contained'
  | 'skill_names_valid';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'installed_layout_resolution') {
    const installed = '/tmp/installed/node_modules/@dirijen/cli';
    if (
      skillsSourceDirFromModulePath(`${installed}/src/cli/skills-resource.ts`) !== `${installed}/src/skills`
    ) {
      return false;
    }
    const global = '/home/user/.bun/install/global/node_modules/@dirijen/cli';
    if (skillsSourceDirFromModulePath(`${global}/src/cli/skills.ts`) !== `${global}/src/skills`) {
      return false;
    }
    const repo = '/workspace/packages/cli';
    return skillsSourceDirFromModulePath(`${repo}/src/cli/skills-resource.ts`) === `${repo}/src/skills`;
  }
  if (id === 'override_precedence') {
    const bundled = '/pkg/src/skills';
    if (resolveSkillsSourceDir(bundled) !== bundled) return false;
    if (resolveSkillsSourceDir(bundled, { resourceDir: '/custom/resources' }) !== '/custom/resources') {
      return false;
    }
    if (resolveSkillsSourceDir(bundled, { sourceDir: '/injected/skills' }) !== '/injected/skills') {
      return false;
    }
    return (
      resolveSkillsSourceDir(bundled, {
        sourceDir: '/injected/skills',
        resourceDir: '/custom/resources',
      }) === '/injected/skills'
    );
  }
  if (id === 'repo_layout_not_referenced') {
    const cliRoot = '/workspace/packages/cli';
    const repoSkills = '/workspace/.agents/skills';
    const resolved = skillsSourceDirFromModulePath(`${cliRoot}/src/cli/skills-resource.ts`);
    if (resolved.includes('/.agents/')) return false;
    if (!resolved.endsWith('/src/skills')) return false;
    if (isContainedInDirectory(repoSkills, resolved)) return false;
    return resolved === `${cliRoot}/src/skills` && isContainedInDirectory(cliRoot, resolved);
  }
  if (id === 'source_paths_contained') {
    const root = '/opt/dirijen/cli/src/skills';
    const sources = resolveSkillSources(root);
    if (sources.length !== SKILL_NAMES.length) return false;
    for (let index = 0; index < SKILL_NAMES.length; index += 1) {
      const entry = sources[index];
      const name = SKILL_NAMES[index];
      if (entry === undefined || name === undefined) return false;
      if (entry.name !== name) return false;
      if (entry.path !== `${root}/${name}/${SKILL_FILE_NAME}`) return false;
      if (!isContainedInDirectory(root, entry.path)) return false;
    }
    if (isContainedInDirectory(root, root)) return false;
    if (
      isContainedInDirectory(
        root,
        '/workspace/packages/cli/src/skills/../../../../.agents/skills/dirijen-recall/SKILL.md',
      )
    ) {
      return false;
    }
    return !isContainedInDirectory(root, '/workspace/.agents/skills/dirijen-recall/SKILL.md');
  }
  if (id === 'skill_names_valid') {
    if (SKILL_FILE_NAME !== 'SKILL.md') return false;
    if (new Set(SKILL_NAMES).size !== SKILL_NAMES.length) return false;
    for (const name of SKILL_NAMES) {
      if (name.includes('/') || name.includes('\\') || name.includes('..')) {
        return false;
      }
    }
    return SKILL_NAMES.includes('dirijen-recall') && SKILL_NAMES.includes('dirijen-agent');
  }
  return false;
};

export const checkSkillsResolutionCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const skillsResolutionCasesHold = () => lastCase === 'none' || caseHolds;
