/**
 * Landing a participant branch in a checkout: preconditions, the hook guard, and
 * all-or-nothing behaviour around the strategy.
 */
import { randomHex } from '@dirijen/platform';
import { CommitRejectedError } from '../errors/index.ts';
import { CoordError, type WorkspaceLease } from '../types.ts';
import { sanitizeSlug } from '../validation/index.ts';
import {
  blockingLocalChanges,
  type Checkpoint,
  changedPaths,
  readHead,
  restoreCheckpoint,
} from './checkpoint.ts';
import { assertCommitIdentity, coAuthorTrailer, commit } from './commit.ts';
import type { WorkspaceConfig } from './config.ts';
import { gitMessage, type WorkspaceGit } from './git.ts';
import { type HookSetup, hookDefiningChanges, readHookSetup } from './hooks.ts';
import {
  applyBranchPatch,
  cherryPickBranch,
  mergeBranch,
  type StrategyContext,
  type StrategyOutcome,
} from './strategies.ts';

export type CommitStrategy = 'merge' | 'cherry-pick' | 'patch';

const STRATEGIES: Readonly<
  Record<CommitStrategy, (ctx: StrategyContext, lease: WorkspaceLease) => Promise<StrategyOutcome>>
> = { merge: mergeBranch, 'cherry-pick': cherryPickBranch, patch: applyBranchPatch };

export interface IntegrationDeps {
  readonly git: WorkspaceGit;
  readonly config: WorkspaceConfig;
  readonly configArgs: readonly string[];
  readonly labelFor: (lease: WorkspaceLease) => string;
  readonly mkdirp: (path: string) => void;
  readonly removeDir: (path: string) => void;
  readonly sleep: (ms: number) => Promise<unknown>;
}

/** Patches create no commit, and previews happen in a disposable worktree. */
const nothingToRestore = (): Promise<void> => Promise.resolve();

interface Run {
  readonly cwd: string;
  readonly hooks: HookSetup | null;
  readonly restore: () => Promise<void>;
  readonly keepConflict: boolean;
  /** Overrides the signing and identity arguments, for throwaway commits. */
  readonly configArgs: readonly string[];
}

function strategyContext(deps: IntegrationDeps, lease: WorkspaceLease, run: Run): StrategyContext {
  const { git, config } = deps;
  const { cwd, hooks } = run;
  return {
    git,
    cwd,
    commit: (args) =>
      commit(git, {
        cwd,
        args,
        configArgs: run.configArgs,
        hooks: hooks !== null,
        hooksInstalled: hooks !== null && hooks.installed.size > 0,
        timeoutMs: config.commitTimeoutMs,
      }),
    async runHook(name, args) {
      if (hooks?.installed.has(name) !== true) return;
      const result = await git(cwd, ['hook', 'run', name, '--', ...args], {
        hooks: true,
        timeoutMs: config.commitTimeoutMs,
      });
      // As in git, only a pre-commit hook can veto.
      if (result.exitCode !== 0 && name === 'pre-merge-commit') {
        throw new CommitRejectedError('hook_failed', `a git hook rejected the commit: ${gitMessage(result)}`);
      }
    },
    restore: run.restore,
    trailer: coAuthorTrailer(lease.participantId, deps.labelFor(lease)),
    keepConflict: run.keepConflict,
  };
}

export async function assertNoMidOperation(git: WorkspaceGit, rootCwd: string): Promise<void> {
  for (const ref of ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD']) {
    const pending = await git(rootCwd, ['rev-parse', '-q', '--verify', ref]);
    if (pending.exitCode === 0) {
      throw new CoordError('WORKTREE_CONFLICT', `root repository '${rootCwd}' has an in-progress ${ref}`);
    }
  }
}

async function guardedHooks(deps: IntegrationDeps, checkpoint: Checkpoint): Promise<HookSetup | null> {
  if (!deps.config.integrationHooks) return null;
  const hooks = await readHookSetup(deps.git, checkpoint.cwd);
  const rewritten = hookDefiningChanges(checkpoint.changed, hooks);
  if (rewritten.length > 0) {
    throw new CommitRejectedError(
      'hooks_modified',
      `not running git hooks that this change rewrites: ${rewritten.join(', ')}.`,
      'Review it, then integrate with strategy "patch" and commit yourself, or restart the host with --skip-integration-hooks.',
    );
  }
  return hooks;
}

async function integrateIntoRoot(
  deps: IntegrationDeps,
  lease: WorkspaceLease,
  strategy: CommitStrategy,
  keepConflict: boolean,
): Promise<StrategyOutcome> {
  const { git } = deps;
  const run = { cwd: lease.rootCwd, keepConflict, configArgs: deps.configArgs };
  if (strategy === 'patch') {
    const ctx = strategyContext(deps, lease, { ...run, hooks: null, restore: nothingToRestore });
    return applyBranchPatch(ctx, lease);
  }

  await assertCommitIdentity(git, lease.rootCwd, deps.configArgs);
  const checkpoint: Checkpoint = {
    cwd: lease.rootCwd,
    head: await readHead(git, lease.rootCwd),
    changed: await changedPaths(git, lease.rootCwd, lease.baseCommit, lease.branch),
  };
  const blocked = await blockingLocalChanges(git, checkpoint);
  if (blocked !== null) return { status: 'conflict', message: blocked };
  const hooks = await guardedHooks(deps, checkpoint);

  let head = checkpoint.head;
  const restore = () => restoreCheckpoint(git, checkpoint, head, deps.sleep);
  const ctx = strategyContext(deps, lease, { ...run, hooks, restore });
  try {
    return await STRATEGIES[strategy](
      {
        ...ctx,
        commit: async (args) => {
          await ctx.commit(args);
          head = await readHead(git, lease.rootCwd);
        },
      },
      lease,
    );
  } catch (error) {
    await restore();
    throw error;
  }
}

/** Preview in a throwaway worktree: conflicts only, so no hooks and no signing. */
async function previewIntegration(
  deps: IntegrationDeps,
  lease: WorkspaceLease,
  strategy: CommitStrategy,
): Promise<StrategyOutcome> {
  const { git, config } = deps;
  await assertCommitIdentity(git, lease.rootCwd, deps.configArgs);
  const stagingDir = `${lease.rootCwd}/${config.metadataDir}/${config.stagingSubdir}`;
  const path = `${stagingDir}/${sanitizeSlug(lease.participantId, 'worker')}-${randomHex(4)}`;
  deps.mkdirp(stagingDir);
  const added = await git(lease.rootCwd, ['worktree', 'add', '--detach', path, 'HEAD']);
  if (added.exitCode !== 0) {
    throw new CoordError(
      'WORKTREE_UNAVAILABLE',
      `failed to create dry-run staging worktree: ${added.stderr.trim()}`,
    );
  }
  try {
    const ctx = strategyContext(deps, lease, {
      cwd: path,
      hooks: null,
      restore: nothingToRestore,
      keepConflict: false,
      configArgs: [...deps.configArgs, '-c', 'commit.gpgsign=false'],
    });
    return await STRATEGIES[strategy](ctx, lease);
  } finally {
    await git(lease.rootCwd, ['worktree', 'remove', '--force', path]);
    await git(lease.rootCwd, ['worktree', 'prune']);
    deps.removeDir(path);
  }
}

export async function integrateBranch(
  deps: IntegrationDeps,
  lease: WorkspaceLease,
  options: { readonly strategy: CommitStrategy; readonly keepConflict: boolean; readonly dryRun: boolean },
): Promise<StrategyOutcome> {
  if (options.dryRun) return previewIntegration(deps, lease, options.strategy);
  return integrateIntoRoot(deps, lease, options.strategy, options.keepConflict);
}
