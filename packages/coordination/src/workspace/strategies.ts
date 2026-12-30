/**
 * The three ways of landing a participant branch. Each creates commits through the
 * injected committer, and leaves undoing them to the caller's `restore`.
 */
import { CoordError, type WorkspaceLease } from '../types.ts';
import { gitMessage, type WorkspaceGit } from './git.ts';

export interface StrategyContext {
  readonly git: WorkspaceGit;
  readonly cwd: string;
  /** Commit what is staged, with the identity, signing and hook policy of this run. */
  readonly commit: (args: readonly string[]) => Promise<void>;
  /** Run a hook git itself would have run, if hooks are enabled. */
  readonly runHook: (name: 'pre-merge-commit' | 'post-merge', args: readonly string[]) => Promise<void>;
  /** Put the checkout back where it was before the strategy started. */
  readonly restore: () => Promise<void>;
  /** Appended to every commit message. */
  readonly trailer: string;
  readonly keepConflict: boolean;
}

export type StrategyOutcome =
  | { readonly status: 'integrated' }
  | { readonly status: 'conflict'; readonly message: string };

const INTEGRATED: StrategyOutcome = { status: 'integrated' };

export async function mergeBranch(ctx: StrategyContext, lease: WorkspaceLease): Promise<StrategyOutcome> {
  // Git's own wording, which `commit-msg` hooks already exempt.
  const subject = `Merge branch '${lease.branch}'`;
  const merged = await ctx.git(ctx.cwd, [
    'merge',
    '--no-ff',
    '--no-commit',
    '-m',
    subject,
    '-m',
    ctx.trailer,
    lease.branch,
  ]);
  if (merged.exitCode !== 0) {
    if (!ctx.keepConflict) await ctx.git(ctx.cwd, ['merge', '--abort']);
    return { status: 'conflict', message: gitMessage(merged) };
  }
  // "Already up to date" leaves nothing to conclude.
  const pending = await ctx.git(ctx.cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (pending.exitCode !== 0) return INTEGRATED;
  await ctx.runHook('pre-merge-commit', []);
  await ctx.commit(['-m', subject, '-m', ctx.trailer]);
  await ctx.runHook('post-merge', ['0']);
  return INTEGRATED;
}

/**
 * A kept conflict is handed to git's own sequencer, so `cherry-pick --continue`
 * picks up the remaining commits.
 */
async function keepCherryPickConflict(ctx: StrategyContext, remaining: readonly string[]): Promise<void> {
  await ctx.git(ctx.cwd, ['reset', '-q', '--merge', 'HEAD']);
  await ctx.git(ctx.cwd, ['cherry-pick', ...remaining]);
}

export async function cherryPickBranch(
  ctx: StrategyContext,
  lease: WorkspaceLease,
): Promise<StrategyOutcome> {
  const listed = await ctx.git(ctx.cwd, ['rev-list', '--reverse', `${lease.baseCommit}..${lease.branch}`]);
  if (listed.exitCode !== 0) {
    throw new CoordError(
      'WORKTREE_UNAVAILABLE',
      `failed to enumerate commits for cherry-pick: ${listed.stderr.trim()}`,
    );
  }
  const commits = listed.stdout.split(/\s+/).filter((sha) => sha !== '');
  for (const [index, sha] of commits.entries()) {
    const picked = await ctx.git(ctx.cwd, ['cherry-pick', '--no-commit', sha]);
    if (picked.exitCode !== 0) {
      if (ctx.keepConflict) await keepCherryPickConflict(ctx, commits.slice(index));
      else await ctx.restore();
      return { status: 'conflict', message: gitMessage(picked) };
    }
    const staged = await ctx.git(ctx.cwd, ['diff', '--cached', '--quiet']);
    if (staged.exitCode !== 0) await ctx.commit(['-C', sha, '--trailer', ctx.trailer]);
  }
  return INTEGRATED;
}

/** Stage the branch as a patch; committing it is left to the person. */
export async function applyBranchPatch(
  ctx: StrategyContext,
  lease: WorkspaceLease,
): Promise<StrategyOutcome> {
  const patch = await ctx.git(ctx.cwd, ['diff', '--binary', `${lease.baseCommit}..${lease.branch}`]);
  if (patch.exitCode !== 0) {
    throw new CoordError(
      'WORKTREE_UNAVAILABLE',
      `failed to generate patch from ${lease.branch}: ${patch.stderr.trim()}`,
    );
  }
  if (patch.stdout.trim() === '') return INTEGRATED;
  const input = patch.stdout;
  if (!ctx.keepConflict) {
    const checked = await ctx.git(ctx.cwd, ['apply', '--check', '--binary'], { input });
    if (checked.exitCode !== 0) return { status: 'conflict', message: gitMessage(checked) };
  }
  const applied = await ctx.git(ctx.cwd, ['apply', '--3way', '--binary'], { input });
  return applied.exitCode === 0 ? INTEGRATED : { status: 'conflict', message: gitMessage(applied) };
}
