/**
 * MODELED — mirrors `packages/adapter-commandcode/src/commandcode-commands.ts`:
 *   - `skillSources` recursive skill-directory walk with the depth > 10 cutoff
 *     and parent-deduplication Set ordering;
 *   - `listCommandCodeCommands` source list construction and ordering (project
 *     `.commandcode/commands`, project skill roots, user `.commandcode/commands`,
 *     user skill roots; workspace sources skipped without `opts.cwd`);
 *   - `commandCodeProjectsRoot`-style HOME/USERPROFILE resolution through
 *     `resolveHomeDir` and POSIX `node:path.join`, with directory names from
 *     `src/descriptor.ts`.
 * The module imports `node:path`/`@dirijen/harness-kit`/`@dirijen/platform`,
 * whose transitive Node built-ins TLA-ts cannot load, so traversal is mirrored
 * over fixed directory-tree fixtures.
 *
 * State: `scenario` selects one representative source/tree branch.
 * Bounds: literal scenario enum; fixed literal trees (chains up to 12 levels
 * to exercise the depth cutoff); POSIX paths only.
 * No constraints or symmetry reductions.
 * Properties: workspace sources skipped without cwd; project/user source order
 * and markdown/skill prefixes; recursive skill parent discovery/dedupe/order;
 * depth > 10 cutoff; root's own SKILL.md not a source; injected HOME /
 * USERPROFILE path construction.
 * Exclusions: filesystem stat/readdir I/O and permission errors, symlink/dir
 * entry ordering beyond fixture order, non-POSIX path semantics,
 * `discoverCommandsFromSources` markdown/frontmatter parsing from harness-kit,
 * host `os.homedir()` fallback.
 *
 * @covers packages/adapter-commandcode/src/commandcode-commands.ts packages/adapter-commandcode/src/descriptor.ts
 */
type Scenario =
  | 'sources_project_home_order'
  | 'sources_no_cwd'
  | 'sources_empty_cwd'
  | 'sources_missing_roots'
  | 'sources_userprofile_home'
  | 'skill_direct_child_source'
  | 'skill_nested_parent_dirs'
  | 'skill_dedupe_same_parent'
  | 'skill_branch_order'
  | 'skill_depth_allowed'
  | 'skill_depth_cutoff'
  | 'skill_root_own_file_not_source'
  | 'skill_missing_child_no_source';

let scenario: Scenario = 'sources_project_home_order';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const joinPosix = (...parts: Array<string>): string => {
  const raw: string[] = [];
  for (const part of parts) {
    if (part === '') continue;
    for (const piece of part.split('/')) raw.push(piece);
  }
  const out: string[] = [];
  for (const piece of raw) {
    if (piece === '' || piece === '.') continue;
    if (piece === '..') {
      const last = out[out.length - 1];
      if (last !== undefined && last !== '..') out.pop();
      else if (out.length === 0 && !parts[0]?.startsWith('/')) out.push('..');
      continue;
    }
    out.push(piece);
  }
  const first = parts[0];
  const absolute = first?.startsWith('/');
  const joined = out.join('/');
  if (absolute) return `/${joined}`;
  return joined;
};

const resolveHomeDir = (env?: Record<string, string>): string | undefined => {
  if (!env) return undefined;
  const home = env['HOME'];
  if (home !== undefined && home.trim() !== '') return home;
  const userProfile = env['USERPROFILE'];
  if (userProfile !== undefined && userProfile.trim() !== '') return userProfile;
  return undefined;
};

interface TreeNode {
  path: string;
  /** Whether `path/SKILL.md` is a regular file (stat().isFile()). */
  skillFile: boolean;
  dirs: TreeNode[];
}

interface SourceOut {
  dir: string;
  kind: 'markdown' | 'skills';
  /** "" models the absent prefix on markdown sources. */
  prefix: string;
}

interface TreeFixture {
  root: string;
  tree: TreeNode;
}

const node = (path: string, skillFile: boolean, dirs: TreeNode[]): TreeNode => ({
  path,
  skillFile,
  dirs,
});

const chainTree = (level: number, remaining: number): TreeNode => {
  const path = level === 0 ? '/r' : `/r/l${level}`;
  if (remaining === 0) return node(path, true, []);
  return node(path, false, [chainTree(level + 1, remaining - 1)]);
};

// skillSources.
const skillSources = (root: TreeNode, prefix: string, depth: number): SourceOut[] => {
  if (depth > 10) return [];
  const parents: string[] = [];
  const addParent = (dir: string) => {
    if (!parents.includes(dir)) parents.push(dir);
  };
  for (const child of root.dirs) {
    if (child.skillFile) addParent(root.path);
    for (const source of skillSources(child, prefix, depth + 1)) {
      addParent(source.dir);
    }
  }
  const out: SourceOut[] = [];
  for (const dir of parents) out.push({ dir, kind: 'skills', prefix });
  return out;
};

const sourcesForRoot = (fixtures: TreeFixture[], rootPath: string): SourceOut[] => {
  for (const fixture of fixtures) {
    if (fixture.root === rootPath) return skillSources(fixture.tree, 'skill:', 0);
  }
  // Missing/unreadable root behaves like an empty readdir result.
  return skillSources(node(rootPath, false, []), 'skill:', 0);
};

const pushAll = (target: SourceOut[], items: SourceOut[]) => {
  for (const item of items) target.push(item);
};

// listCommandCodeCommands source construction (discoverCommandsFromSources is
// out of scope).
const listSources = (
  opts: { cwd?: string; env?: Record<string, string> },
  fixtures: TreeFixture[],
): SourceOut[] => {
  const home = resolveHomeDir(opts.env);
  const sources: SourceOut[] = [];
  if (opts.cwd) {
    sources.push({
      dir: joinPosix(opts.cwd, '.commandcode', 'commands'),
      kind: 'markdown',
      prefix: '',
    });
    pushAll(sources, sourcesForRoot(fixtures, joinPosix(opts.cwd, '.commandcode', 'skills')));
    pushAll(sources, sourcesForRoot(fixtures, joinPosix(opts.cwd, '.agents', 'skills')));
  }
  if (home !== undefined) {
    sources.push({
      dir: joinPosix(home, '.commandcode', 'commands'),
      kind: 'markdown',
      prefix: '',
    });
    pushAll(sources, sourcesForRoot(fixtures, joinPosix(home, '.commandcode', 'skills')));
    pushAll(sources, sourcesForRoot(fixtures, joinPosix(home, '.agents', 'skills')));
  }
  return sources;
};

// --- invariants --------------------------------------------------------------

export const commandSourceRulesHold = () => {
  if (scenario === 'sources_project_home_order') {
    const workspace = '/workspace';
    const home = '/home/user';
    const fixtures: TreeFixture[] = [
      {
        root: `${workspace}/.commandcode/skills`,
        tree: node(`${workspace}/.commandcode/skills`, false, [
          node(`${workspace}/.commandcode/skills/review`, true, []),
        ]),
      },
      {
        root: `${workspace}/.agents/skills`,
        tree: node(`${workspace}/.agents/skills`, false, [
          node(`${workspace}/.agents/skills/helper`, true, []),
        ]),
      },
      {
        root: `${home}/.commandcode/skills`,
        tree: node(`${home}/.commandcode/skills`, false, [
          node(`${home}/.commandcode/skills/user-skill`, true, []),
        ]),
      },
      {
        root: `${home}/.agents/skills`,
        tree: node(`${home}/.agents/skills`, false, [node(`${home}/.agents/skills/home-helper`, true, [])]),
      },
    ];
    const sources = listSources({ cwd: workspace, env: { HOME: home } }, fixtures);
    return (
      sources.length === 6 &&
      sources[0]?.dir === `${workspace}/.commandcode/commands` &&
      sources[0]?.kind === 'markdown' &&
      sources[0]?.prefix === '' &&
      sources[1]?.dir === `${workspace}/.commandcode/skills` &&
      sources[1]?.kind === 'skills' &&
      sources[1]?.prefix === 'skill:' &&
      sources[2]?.dir === `${workspace}/.agents/skills` &&
      sources[2]?.prefix === 'skill:' &&
      sources[3]?.dir === `${home}/.commandcode/commands` &&
      sources[3]?.kind === 'markdown' &&
      sources[4]?.dir === `${home}/.commandcode/skills` &&
      sources[5]?.dir === `${home}/.agents/skills`
    );
  }
  if (scenario === 'sources_no_cwd') {
    const home = '/home/user';
    const fixtures: TreeFixture[] = [
      {
        root: `${home}/.commandcode/skills`,
        tree: node(`${home}/.commandcode/skills`, false, [
          node(`${home}/.commandcode/skills/user-skill`, true, []),
        ]),
      },
      {
        root: `${home}/.agents/skills`,
        tree: node(`${home}/.agents/skills`, false, []),
      },
    ];
    const sources = listSources({ env: { HOME: home } }, fixtures);
    return (
      sources.length === 2 &&
      sources[0]?.dir === `${home}/.commandcode/commands` &&
      sources[0]?.kind === 'markdown' &&
      sources[1]?.dir === `${home}/.commandcode/skills` &&
      sources[1]?.kind === 'skills' &&
      sources[1]?.prefix === 'skill:'
    );
  }
  if (scenario === 'sources_empty_cwd') {
    const sources = listSources({ cwd: '', env: { HOME: '/home/user' } }, []);
    return (
      sources.length === 1 &&
      sources[0]?.dir === '/home/user/.commandcode/commands' &&
      sources[0]?.kind === 'markdown'
    );
  }
  if (scenario === 'sources_missing_roots') {
    const sources = listSources({ cwd: '/workspace', env: { HOME: '/home/user' } }, []);
    return (
      sources.length === 2 &&
      sources[0]?.dir === '/workspace/.commandcode/commands' &&
      sources[1]?.dir === '/home/user/.commandcode/commands' &&
      sources[0]?.kind === 'markdown' &&
      sources[1]?.kind === 'markdown'
    );
  }
  if (scenario === 'sources_userprofile_home') {
    const fixtures: TreeFixture[] = [
      {
        root: '/home/win/.commandcode/skills',
        tree: node('/home/win/.commandcode/skills', false, [
          node('/home/win/.commandcode/skills/s', true, []),
        ]),
      },
    ];
    const sources = listSources({ env: { HOME: '   ', USERPROFILE: '/home/win' } }, fixtures);
    return (
      sources.length === 2 &&
      sources[0]?.dir === '/home/win/.commandcode/commands' &&
      sources[1]?.dir === '/home/win/.commandcode/skills' &&
      sources[1]?.kind === 'skills'
    );
  }
  return true;
};

export const skillTraversalRulesHold = () => {
  if (!scenario.startsWith('skill_')) return true;
  if (scenario === 'skill_direct_child_source') {
    const tree = node('/r', false, [node('/r/s', true, [])]);
    const sources = skillSources(tree, 'skill:', 0);
    return (
      sources.length === 1 &&
      sources[0]?.dir === '/r' &&
      sources[0]?.kind === 'skills' &&
      sources[0]?.prefix === 'skill:'
    );
  }
  if (scenario === 'skill_nested_parent_dirs') {
    const tree = node('/r', false, [node('/r/docs', false, [node('/r/docs/code-review', true, [])])]);
    const sources = skillSources(tree, 'skill:', 0);
    return sources.length === 1 && sources[0]?.dir === '/r/docs' && sources[0]?.kind === 'skills';
  }
  if (scenario === 'skill_dedupe_same_parent') {
    const tree = node('/r', false, [
      node('/r/s1', true, []),
      node('/r/s2', true, []),
      node('/r/docs', false, [node('/r/docs/s3', true, []), node('/r/docs/s4', true, [])]),
    ]);
    const sources = skillSources(tree, 'skill:', 0);
    return sources.length === 2 && sources[0]?.dir === '/r' && sources[1]?.dir === '/r/docs';
  }
  if (scenario === 'skill_branch_order') {
    const tree = node('/r', false, [
      node('/r/a', true, []),
      node('/r/b', false, [node('/r/b/c', true, [])]),
      node('/r/d', false, [node('/r/d/e', true, []), node('/r/d/f', true, [])]),
    ]);
    const sources = skillSources(tree, 'skill:', 0);
    return (
      sources.length === 3 &&
      sources[0]?.dir === '/r' &&
      sources[1]?.dir === '/r/b' &&
      sources[2]?.dir === '/r/d'
    );
  }
  if (scenario === 'skill_depth_allowed') {
    const sources = skillSources(chainTree(0, 11), 'skill:', 0);
    return sources.length === 1 && sources[0]?.dir === '/r/l10';
  }
  if (scenario === 'skill_depth_cutoff') {
    return skillSources(chainTree(0, 12), 'skill:', 0).length === 0;
  }
  if (scenario === 'skill_root_own_file_not_source') {
    const tree = node('/r', true, []);
    return skillSources(tree, 'skill:', 0).length === 0;
  }
  if (scenario === 'skill_missing_child_no_source') {
    const tree = node('/r', false, [node('/r/a', false, [node('/r/a/b', false, [])])]);
    return skillSources(tree, 'skill:', 0).length === 0;
  }
  return true;
};
