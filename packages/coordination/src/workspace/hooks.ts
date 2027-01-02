/**
 * Which hooks an integration would run, and whether the change being integrated
 * rewrites them. A tracked hooks directory is code the participant can edit, and
 * it would execute on the host as soon as the merged files are in place.
 */
import { resolveFrom } from '@dirijen/platform';
import { nodeFileSystem } from '@dirijen/platform/fs';
import { CoordError } from '../types.ts';
import type { WorkspaceGit } from './git.ts';

const COMMIT_HOOKS = [
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'post-merge',
] as const;

/** Files that installed hooks of common hook managers execute commands from. */
const HOOK_MANAGER_PATHS: readonly string[] = [
  '.husky/',
  '.pre-commit-config.yaml',
  '.pre-commit-config.yml',
  'lefthook.yml',
  'lefthook.yaml',
  'lefthook.toml',
  'lefthook.json',
  '.lefthook.yml',
  '.lefthook.yaml',
  '.lefthook.toml',
  '.lefthook.json',
];

export interface HookSetup {
  /** The hooks directory relative to the checkout (`''` is the root), per spelling. */
  readonly trackedDirs: readonly string[];
  readonly installed: ReadonlySet<string>;
}

function toPosixSlashes(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/, '');
}

/** `path` relative to `root`, or `null` when it lies outside. */
export function relativeTo(root: string, path: string): string | null {
  const base = toPosixSlashes(root);
  const target = toPosixSlashes(path);
  // Windows drive-letter paths can differ in slash style or drive/dir casing.
  const foldCase = /^[a-z]:\//i.test(base) && /^[a-z]:\//i.test(target);
  const cmpBase = foldCase ? base.toLowerCase() : base;
  const cmpTarget = foldCase ? target.toLowerCase() : target;
  if (cmpTarget === cmpBase) return '';
  return cmpTarget.startsWith(`${cmpBase}/`) ? target.slice(base.length + 1) : null;
}

function realPath(path: string): string {
  try {
    return nodeFileSystem.realpathSync(path);
  } catch {
    return path;
  }
}

/** Changed paths that define what the hooks execute. Compared without case, for folding filesystems. */
export function hookDefiningChanges(changed: readonly string[], hooks: HookSetup): string[] {
  const dirs = hooks.trackedDirs.map((dir) => dir.toLowerCase());
  const managers = hooks.installed.size > 0 ? HOOK_MANAGER_PATHS : [];
  return changed.filter((path) => {
    const lower = path.toLowerCase();
    return (
      dirs.some((dir) => dir === '' || lower === dir || lower.startsWith(`${dir}/`)) ||
      managers.some((entry) => (entry.endsWith('/') ? lower.startsWith(entry) : lower === entry))
    );
  });
}

export async function readHookSetup(git: WorkspaceGit, root: string): Promise<HookSetup> {
  const result = await git(root, ['rev-parse', '--git-path', 'hooks'], { hooks: true });
  const printed = result.stdout.trim();
  // Not knowing where the hooks are must not read as "there are none".
  if (result.exitCode !== 0 || printed === '') {
    throw new CoordError('WORKTREE_UNAVAILABLE', `could not locate the git hooks of '${root}'`);
  }
  const dir = resolveFrom(root, printed);
  const spellings = [relativeTo(root, dir), relativeTo(realPath(root), realPath(dir))];
  return {
    trackedDirs: [...new Set(spellings.filter((entry): entry is string => entry !== null))],
    installed: new Set(COMMIT_HOOKS.filter((name) => nodeFileSystem.existsSync(`${dir}/${name}`))),
  };
}
