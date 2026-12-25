/**
 * P6 — Workspace Lease.
 *
 * Optional isolated git worktree per participant with path-containment guards,
 * dirty-parent propagation, base-relative diffs (committed + uncommitted),
 * serialized integration (`merge | patch | cherry-pick | discard`), and
 * automatic cleanup on clean landing.
 */

import { randomBytes } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  createCliGitRunner,
  DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  type GitRunner,
} from '@dirijen/platform';
import { WORKSPACE_DIR_NAME } from '@dirijen/platform/config';
import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import { Cause, Effect, Exit, Option } from 'effect';
import {
  GitOutputExceededError,
  type GitRunFailure,
  GitSpawnError,
  GitTimeoutError,
  gitFailureToCoordError,
} from './errors.ts';
import { newWorkspaceId } from './ids.ts';
import { type CoordinationFsPort, defaultCoordinationFs } from './io-ports.ts';
import type { JournalService } from './journal.ts';
import { createKeyedMutex } from './lock/keyed-mutex.ts';
import type { CoordStore } from './store.ts';
import { CoordError, type WorkspaceLease, type WorkspacePort } from './types.ts';
import { sanitizeSlug } from './validation.ts';

export type { GitRunner };

export interface GitRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface WorkspaceGitIdentity {
  readonly name?: string;
  readonly email?: string;
  readonly gpgSign?: boolean;
}

export interface WorkspaceConfig {
  /** Directory (relative to repo root) holding coordination worktrees/staging and excluded from git status. */
  readonly metadataDir: string;
  readonly worktreeSubdir: string;
  readonly stagingSubdir: string;
  /** Branch prefix for isolated participant worktrees. */
  readonly branchPrefix: string;
  /** Branch/label prefix for readonly inspection worktrees. */
  readonly readonlyBranchPrefix: string;
  /** Repo-relative seeded skill path copied into new worktrees, or null to disable seeding. */
  readonly seededSkillRel: string | null;
  readonly gitTimeoutMs: number;
  readonly gitMaxOutputBytes: number;
  /** Collision-suffix search ceiling for worktree slugs and participant names. */
  readonly maxSlugAttempts: number;
  readonly gitIdentity: WorkspaceGitIdentity;
}

export const COORD_BRANCH_PREFIX = 'dirijen/coord';
export const COORD_READONLY_BRANCH_PREFIX = 'dirijen/readonly';
export const DEFAULT_SEEDED_SKILL_REL = '.agents/skills/dirijen-agent/SKILL.md';
export const DEFAULT_WORKSPACE_SLUG_ATTEMPTS = 1000;
export const DEFAULT_WORKSPACE_CONFIG: WorkspaceConfig = Object.freeze({
  metadataDir: WORKSPACE_DIR_NAME,
  worktreeSubdir: 'worktrees',
  stagingSubdir: 'staging',
  branchPrefix: COORD_BRANCH_PREFIX,
  readonlyBranchPrefix: COORD_READONLY_BRANCH_PREFIX,
  seededSkillRel: DEFAULT_SEEDED_SKILL_REL,
  gitTimeoutMs: DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  gitMaxOutputBytes: DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
  maxSlugAttempts: DEFAULT_WORKSPACE_SLUG_ATTEMPTS,
  gitIdentity: Object.freeze({
    name: 'Dirijen Coordinator',
    email: 'coord@example.com',
    gpgSign: false,
  }),
});

export interface WorkspaceServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly git?: GitRunner;
  readonly fs?: CoordinationFsPort;
  readonly now?: () => number;
  /** Complete or partial workspace layout/timeout configuration. */
  readonly config?: Partial<WorkspaceConfig>;
  /** Convenience overrides (take precedence over `config`). */
  readonly metadataDir?: string;
  readonly worktreeSubdir?: string;
  readonly stagingSubdir?: string;
  readonly branchPrefix?: string;
  readonly readonlyBranchPrefix?: string;
  readonly seededSkillRel?: string | null;
  readonly gitTimeoutMs?: number;
  readonly gitMaxOutputBytes?: number;
  readonly maxSlugAttempts?: number;
  readonly gitIdentity?: WorkspaceGitIdentity;
}

export function resolveWorkspaceConfig(
  opts: Pick<
    WorkspaceServiceOptions,
    | 'config'
    | 'metadataDir'
    | 'worktreeSubdir'
    | 'stagingSubdir'
    | 'branchPrefix'
    | 'readonlyBranchPrefix'
    | 'seededSkillRel'
    | 'gitTimeoutMs'
    | 'gitMaxOutputBytes'
    | 'maxSlugAttempts'
    | 'gitIdentity'
  > = {},
): WorkspaceConfig {
  const base = { ...DEFAULT_WORKSPACE_CONFIG, ...(opts.config ?? {}) };
  const identity = { ...DEFAULT_WORKSPACE_CONFIG.gitIdentity, ...(opts.gitIdentity ?? {}) };
  const merged: WorkspaceConfig = {
    metadataDir: opts.metadataDir ?? base.metadataDir,
    worktreeSubdir: opts.worktreeSubdir ?? base.worktreeSubdir,
    stagingSubdir: opts.stagingSubdir ?? base.stagingSubdir,
    branchPrefix: opts.branchPrefix ?? base.branchPrefix,
    readonlyBranchPrefix: opts.readonlyBranchPrefix ?? base.readonlyBranchPrefix,
    seededSkillRel: opts.seededSkillRel !== undefined ? opts.seededSkillRel : base.seededSkillRel,
    gitTimeoutMs: resolveTimeoutMs(
      opts.gitTimeoutMs ?? base.gitTimeoutMs,
      DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
    ),
    gitMaxOutputBytes: Math.max(1, Math.floor(opts.gitMaxOutputBytes ?? base.gitMaxOutputBytes)),
    maxSlugAttempts: Math.max(1, Math.floor(opts.maxSlugAttempts ?? base.maxSlugAttempts)),
    gitIdentity: identity,
  };
  return merged;
}

function gitIdentityArgs(identity: WorkspaceGitIdentity): readonly string[] {
  const args: string[] = [];
  if (identity.name !== undefined) args.push('-c', `user.name=${identity.name}`);
  if (identity.email !== undefined) args.push('-c', `user.email=${identity.email}`);
  if (identity.gpgSign !== undefined) {
    args.push('-c', `commit.gpgsign=${identity.gpgSign ? 'true' : 'false'}`);
  }
  return args;
}

/**
 * Run one git command as a scoped Effect over the shared platform runner.
 *
 * The platform runner owns child lifecycle, timeout termination, and output
 * bounds; this adapter maps its failure codes back onto coordination's typed
 * Effect failures.
 */
function runGitEffectWithRunner(
  runner: GitRunner,
  defaults: { readonly timeoutMs: number; readonly maxOutputBytes: number },
  cwd: string,
  args: readonly string[],
  opts?: { readonly input?: string; readonly timeoutMs?: number; readonly maxOutputBytes?: number },
): Effect.Effect<GitRunResult, GitRunFailure> {
  const command = args[0] ?? '';
  const timeoutMs = resolveTimeoutMs(opts?.timeoutMs, defaults.timeoutMs);
  const limitBytes = opts?.maxOutputBytes ?? defaults.maxOutputBytes;
  return Effect.tryPromise({
    try: async () => {
      const result = await runner.exec(cwd, args, {
        timeoutMs,
        maxBytes: limitBytes,
        ...(opts?.input !== undefined ? { input: opts.input } : {}),
      });
      if (result.ok) {
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
      }
      if (result.code === 'timeout') throw new GitTimeoutError({ command, timeoutMs });
      if (result.code === 'cap') throw new GitOutputExceededError({ limitBytes });
      throw new GitSpawnError({ command, cause: new Error(result.message) });
    },
    catch: (error) =>
      error instanceof GitTimeoutError ||
      error instanceof GitOutputExceededError ||
      error instanceof GitSpawnError
        ? error
        : new GitSpawnError({ command, cause: error }),
  });
}

const PLATFORM_GIT_DEFAULTS = {
  timeoutMs: DEFAULT_COORDINATION_WORKSPACE_GIT_TIMEOUT_MS,
  maxOutputBytes: DEFAULT_COORDINATION_WORKSPACE_GIT_MAX_BYTES,
} as const;

const DEFAULT_GIT_RUNNER: GitRunner = createCliGitRunner({
  timeoutMs: PLATFORM_GIT_DEFAULTS.timeoutMs,
  maxBytes: PLATFORM_GIT_DEFAULTS.maxOutputBytes,
});

/** Run one git command through the shared platform port as a typed Effect. */
export function runGitEffect(
  cwd: string,
  args: readonly string[],
  opts?: { readonly input?: string; readonly timeoutMs?: number; readonly maxOutputBytes?: number },
): Effect.Effect<GitRunResult, GitRunFailure> {
  return runGitEffectWithRunner(DEFAULT_GIT_RUNNER, PLATFORM_GIT_DEFAULTS, cwd, args, opts);
}

async function gitExec(
  runner: GitRunner,
  defaults: { readonly timeoutMs: number; readonly maxOutputBytes: number },
  cwd: string,
  args: readonly string[],
  opts?: { readonly input?: string; readonly timeoutMs?: number; readonly maxOutputBytes?: number },
): Promise<GitRunResult> {
  const exit = await Effect.runPromiseExit(runGitEffectWithRunner(runner, defaults, cwd, args, opts));
  if (Exit.isSuccess(exit)) return exit.value;
  const expected = Cause.findErrorOption(exit.cause);
  if (Option.isSome(expected)) throw gitFailureToCoordError(expected.value);
  throw Cause.squash(exit.cause);
}

function ensureInside(parent: string, child: string): void {
  const rel = relative(parent, child);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new CoordError('WORKTREE_UNAVAILABLE', `worktree path '${child}' escapes '${parent}'`);
  }
}

async function ensureDirijenExcluded(
  git: GitRunner,
  defaults: { readonly timeoutMs: number; readonly maxOutputBytes: number },
  fs: CoordinationFsPort,
  repoRoot: string,
  metadataDir: string,
): Promise<void> {
  const commonRes = await gitExec(git, defaults, repoRoot, ['rev-parse', '--git-common-dir']);
  if (commonRes.exitCode !== 0) return;
  const rawCommon = commonRes.stdout.trim();
  const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(repoRoot, rawCommon);
  const excludePath = join(commonDir, 'info', 'exclude');
  fs.mkdirSync(dirname(excludePath), { recursive: true });
  const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath) : '';
  const lines = existing.split(/\r?\n/);
  if (!lines.some((line) => line.trim() === `${metadataDir}/` || line.trim() === metadataDir)) {
    const prefix = existing !== '' && !existing.endsWith('\n') ? '\n' : '';
    fs.writeFileSync(excludePath, `${existing}${prefix}${metadataDir}/\n`, 'utf8');
  }
}

export function createWorkspaceService(opts: WorkspaceServiceOptions): WorkspacePort {
  const { store, journal } = opts;
  const config = resolveWorkspaceConfig(opts);
  const git =
    opts.git ??
    createCliGitRunner({
      timeoutMs: config.gitTimeoutMs,
      maxBytes: config.gitMaxOutputBytes,
    });
  const gitDefaults = {
    timeoutMs: config.gitTimeoutMs,
    maxOutputBytes: config.gitMaxOutputBytes,
  };
  const identityArgs = gitIdentityArgs(config.gitIdentity);
  const metadataPrefix = `${config.metadataDir}/`;
  const readonlyBranchPrefix = `${config.readonlyBranchPrefix}/`;
  const fs = opts.fs ?? defaultCoordinationFs;
  const runGit = (
    cwd: string,
    args: readonly string[],
    gitOpts?: { readonly input?: string; readonly timeoutMs?: number; readonly maxOutputBytes?: number },
  ): Promise<GitRunResult> => gitExec(git, gitDefaults, cwd, args, gitOpts);
  const now = opts.now ?? (() => Date.now());
  const withRootLock = createKeyedMutex((rootCwd: string) => resolve(rootCwd));

  const cleanupWorktree = async (lease: WorkspaceLease): Promise<void> => {
    if (fs.existsSync(lease.worktreePath)) {
      await runGit(lease.rootCwd, ['worktree', 'remove', '--force', lease.worktreePath]);
    }
    await runGit(lease.rootCwd, ['worktree', 'prune']);
    if (!lease.branch.startsWith(readonlyBranchPrefix)) {
      await runGit(lease.rootCwd, ['branch', '-D', lease.branch]);
    }
  };

  const listWorktreeUntracked = async (worktreePath: string, seededSkillPath?: string): Promise<string[]> => {
    const statusRes = await runGit(worktreePath, ['status', '--porcelain=v1', '-uall']);
    if (statusRes.exitCode !== 0) return [];
    const excludedSkill = seededSkillPath;
    const untracked: string[] = [];
    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (!line.startsWith('?? ')) continue;
      const path = line.slice(3).trim();
      if (path === '' || path.startsWith(metadataPrefix) || path === config.metadataDir) continue;
      if (excludedSkill !== undefined && path === excludedSkill) continue;
      untracked.push(path);
    }
    return untracked;
  };

  const snapshotWorktreeIfDirty = async (lease: WorkspaceLease): Promise<void> => {
    const persisted = store.getWorkspaceByParticipant(lease.participantId);
    const seededSkillPath = lease.seededSkillPath ?? persisted?.seededSkillPath;
    const untracked = await listWorktreeUntracked(lease.worktreePath, seededSkillPath);
    const trackedDirty = await runGit(lease.worktreePath, ['diff', '--name-only', 'HEAD']);
    if (untracked.length === 0 && trackedDirty.stdout.trim() === '') return;

    const addRes = await runGit(lease.worktreePath, ['add', '-A']);
    if (addRes.exitCode !== 0) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `failed to stage worktree changes before snapshot: ${addRes.stderr.trim() || addRes.stdout.trim()}`,
      );
    }
    if (seededSkillPath !== undefined) {
      const resetRes = await runGit(lease.worktreePath, ['reset', 'HEAD', '--', seededSkillPath]);
      if (resetRes.exitCode !== 0) {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          `failed to unstage seeded skill before snapshot commit: ${resetRes.stderr.trim() || resetRes.stdout.trim()}`,
        );
      }
    }
    const stagedCheck = await runGit(lease.worktreePath, ['diff', '--cached', '--quiet']);
    if (stagedCheck.exitCode !== 0) {
      const commitRes = await runGit(lease.worktreePath, [
        ...identityArgs,
        'commit',
        '--no-verify',
        '-m',
        `dirijen: snapshot ${lease.participantId}`,
      ]);
      if (commitRes.exitCode !== 0) {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          `failed to snapshot worktree commit: ${commitRes.stderr.trim() || commitRes.stdout.trim()}`,
        );
      }
    }
  };

  const create: WorkspacePort['create'] = async (input) => {
    const topRes = await runGit(input.rootCwd, ['rev-parse', '--show-toplevel']);
    if (topRes.exitCode !== 0) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `cwd '${input.rootCwd}' is not inside a git repository`,
        'Use --workspace shared for non-git directories.',
      );
    }
    const repoRoot = topRes.stdout.trim();

    return withRootLock(repoRoot, async () => {
      let targetRef = input.baseRef?.trim() || 'HEAD';
      if (input.fromParticipantId !== undefined) {
        const srcLease = store.getWorkspaceByParticipant(input.fromParticipantId);
        if (srcLease === null) {
          throw new CoordError(
            'WORKTREE_UNAVAILABLE',
            `source participant '${input.fromParticipantId}' has no workspace lease`,
          );
        }
        if (fs.existsSync(srcLease.worktreePath)) {
          await snapshotWorktreeIfDirty(srcLease);
        }
        targetRef = srcLease.branch;
      }

      const headRes = await runGit(repoRoot, ['rev-parse', '--verify', `${targetRef}^{commit}`]);
      if (headRes.exitCode !== 0 || headRes.stdout.trim() === '') {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          input.baseRef !== undefined || input.fromParticipantId !== undefined
            ? `base reference '${targetRef}' could not be resolved`
            : `repository '${repoRoot}' has no commits yet (HEAD missing)`,
          'Create an initial commit or use --workspace shared.',
        );
      }
      const baseCommit = headRes.stdout.trim();

      await ensureDirijenExcluded(git, gitDefaults, fs, repoRoot, config.metadataDir);

      const safeRootSegment = sanitizeSlug(input.rootId, 'worker');
      const worktreeBase = resolve(repoRoot, config.metadataDir, config.worktreeSubdir);
      const worktreeRoot = resolve(worktreeBase, safeRootSegment);
      ensureInside(worktreeBase, worktreeRoot);
      fs.mkdirSync(worktreeRoot, { recursive: true });

      const baseSlug = sanitizeSlug(input.slug, 'worker');
      let slug = baseSlug;
      for (let i = 2; fs.existsSync(join(worktreeRoot, slug)) && i < config.maxSlugAttempts; i += 1) {
        slug = `${baseSlug}-${i}`;
      }

      const worktreePath = resolve(worktreeRoot, slug);
      ensureInside(worktreeRoot, worktreePath);

      const isReadonly = input.readonly === true;
      const branch = isReadonly
        ? `${config.readonlyBranchPrefix}/${baseCommit.slice(0, 12)}`
        : `${config.branchPrefix}/${safeRootSegment}/${slug}`;
      if (!isReadonly) {
        const checkBranch = await runGit(repoRoot, ['check-ref-format', '--branch', branch]);
        if (checkBranch.exitCode !== 0) {
          throw new CoordError('WORKTREE_UNAVAILABLE', `invalid branch name '${branch}'`);
        }
      }

      const addArgs = isReadonly
        ? ['worktree', 'add', '--detach', worktreePath, baseCommit]
        : ['worktree', 'add', '-b', branch, worktreePath, baseCommit];
      const addRes = await runGit(repoRoot, addArgs);
      if (addRes.exitCode !== 0) {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          `failed to create worktree '${worktreePath}': ${addRes.stderr.trim()}`,
        );
      }

      if (input.includeDirty === true && !isReadonly) {
        const dirtyDiff = await runGit(repoRoot, ['diff', '--binary', 'HEAD']);
        if (dirtyDiff.exitCode === 0 && dirtyDiff.stdout.trim() !== '') {
          const applyRes = await runGit(worktreePath, ['apply', '--binary', '--allow-empty'], {
            input: dirtyDiff.stdout,
          });
          if (applyRes.exitCode !== 0) {
            await runGit(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
            await runGit(repoRoot, ['worktree', 'prune']);
            await runGit(repoRoot, ['branch', '-D', branch]);
            throw new CoordError(
              'WORKTREE_UNAVAILABLE',
              `failed to apply parent dirty changes into worktree: ${applyRes.stderr.trim()}`,
            );
          }
        }
      }

      // Seed untracked dirijen-agent skill into worktree so child harnesses can discover it.
      let seededSkillPath: string | undefined;
      if (config.seededSkillRel !== null && config.seededSkillRel.trim() !== '') {
        const seedRel = config.seededSkillRel;
        const srcSkill = join(repoRoot, seedRel);
        const dstSkill = join(worktreePath, seedRel);
        if (!isReadonly && fs.existsSync(srcSkill) && !fs.existsSync(dstSkill)) {
          fs.mkdirSync(dirname(dstSkill), { recursive: true });
          fs.copyFileSync(srcSkill, dstSkill);
          seededSkillPath = seedRel;
        }
      }

      const lease: WorkspaceLease = {
        id: newWorkspaceId(),
        participantId: input.participantId,
        rootCwd: repoRoot,
        worktreePath,
        branch,
        baseCommit,
        ...(seededSkillPath !== undefined ? { seededSkillPath } : {}),
        createdAt: now(),
        integratedAt: null,
      };
      store.putWorkspace(lease);

      await journal.append({
        type: 'workspace.created',
        rootId: input.rootId,
        subjectId: input.participantId,
        data: {
          workspaceId: lease.id,
          worktreePath: lease.worktreePath,
          branch: lease.branch,
          baseCommit: lease.baseCommit,
          ...(isReadonly ? { readonly: true } : {}),
        },
      });

      return lease;
    });
  };

  const diff: WorkspacePort['diff'] = async (lease, diffOpts = {}) => {
    if (!fs.existsSync(lease.worktreePath)) {
      throw new CoordError('WORKTREE_UNAVAILABLE', `worktree '${lease.worktreePath}' does not exist`);
    }
    const persisted = store.getWorkspaceByParticipant(lease.participantId);
    const seededSkillPath = lease.seededSkillPath ?? persisted?.seededSkillPath;
    const statRes = await runGit(lease.worktreePath, ['diff', '--stat', lease.baseCommit]);
    const patchRes =
      diffOpts.stat === true ? { stdout: '' } : await runGit(lease.worktreePath, ['diff', lease.baseCommit]);
    const untracked = await listWorktreeUntracked(lease.worktreePath, seededSkillPath);
    return {
      stat: statRes.stdout.trim(),
      patch: patchRes.stdout,
      untracked,
    };
  };

  const runIntegrationStrategy = async (
    targetCwd: string,
    lease: WorkspaceLease,
    integrateOpts: {
      readonly strategy: 'merge' | 'cherry-pick' | 'patch';
      readonly keepConflict?: boolean;
    },
  ): Promise<{ readonly status: 'integrated' | 'conflict'; readonly message?: string }> => {
    if (integrateOpts.strategy === 'merge') {
      const res = await runGit(targetCwd, [
        ...identityArgs,
        'merge',
        '--no-verify',
        '--no-ff',
        lease.branch,
        '-m',
        `Merge ${lease.branch}`,
      ]);
      if (res.exitCode !== 0) {
        if (integrateOpts.keepConflict !== true) {
          await runGit(targetCwd, ['merge', '--abort']);
        }
        return { status: 'conflict', message: res.stderr.trim() || res.stdout.trim() };
      }
      return { status: 'integrated' };
    }
    if (integrateOpts.strategy === 'cherry-pick') {
      const range = `${lease.baseCommit}..${lease.branch}`;
      const revList = await runGit(targetCwd, ['rev-list', '--reverse', range]);
      if (revList.exitCode !== 0) {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          `failed to enumerate commits for cherry-pick: ${revList.stderr.trim()}`,
        );
      }
      const commits = revList.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s !== '');
      if (commits.length > 0) {
        const res = await runGit(targetCwd, [...identityArgs, 'cherry-pick', ...commits]);
        if (res.exitCode !== 0) {
          if (integrateOpts.keepConflict !== true) {
            await runGit(targetCwd, ['cherry-pick', '--abort']);
          }
          return { status: 'conflict', message: res.stderr.trim() || res.stdout.trim() };
        }
      }
      return { status: 'integrated' };
    }
    const patch = await runGit(targetCwd, ['diff', '--binary', `${lease.baseCommit}..${lease.branch}`]);
    if (patch.exitCode !== 0) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `failed to generate patch from ${lease.branch}: ${patch.stderr.trim()}`,
      );
    }
    if (patch.stdout.trim() !== '') {
      if (integrateOpts.keepConflict !== true) {
        const checkRes = await runGit(targetCwd, ['apply', '--check', '--binary'], {
          input: patch.stdout,
        });
        if (checkRes.exitCode !== 0) {
          return { status: 'conflict', message: checkRes.stderr.trim() || checkRes.stdout.trim() };
        }
      }
      const applyRes = await runGit(targetCwd, ['apply', '--3way', '--binary'], {
        input: patch.stdout,
      });
      if (applyRes.exitCode !== 0) {
        return { status: 'conflict', message: applyRes.stderr.trim() || applyRes.stdout.trim() };
      }
    }
    return { status: 'integrated' };
  };

  const integrate: WorkspacePort['integrate'] = async (lease, integrateOpts) => {
    return withRootLock(lease.rootCwd, async () => {
      if (integrateOpts.strategy === 'discard') {
        if (integrateOpts.dryRun !== true && integrateOpts.keepWorktree !== true) {
          await cleanupWorktree(lease);
        }
        return {
          status: 'discarded',
          ...(integrateOpts.dryRun === true ? { dryRun: true } : {}),
        };
      }

      if (lease.branch.startsWith(readonlyBranchPrefix)) {
        throw new CoordError('INVALID_STATE', 'cannot integrate a readonly inspection worktree');
      }

      if (!fs.existsSync(lease.worktreePath)) {
        throw new CoordError('WORKTREE_UNAVAILABLE', `worktree '${lease.worktreePath}' does not exist`);
      }

      // Fail fast if root repo is already mid-merge/rebase/cherry-pick (for real integrates).
      if (integrateOpts.dryRun !== true) {
        for (const ref of ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD']) {
          const mid = await runGit(lease.rootCwd, ['rev-parse', '-q', '--verify', ref]);
          if (mid.exitCode === 0) {
            throw new CoordError(
              'WORKTREE_CONFLICT',
              `root repository '${lease.rootCwd}' has an in-progress ${ref}`,
            );
          }
        }
      }

      await snapshotWorktreeIfDirty(lease);

      const mergeStrategy: 'merge' | 'patch' | 'cherry-pick' = integrateOpts.strategy;
      if (integrateOpts.dryRun === true) {
        const stagingPath = resolve(
          lease.rootCwd,
          config.metadataDir,
          config.stagingSubdir,
          `${sanitizeSlug(lease.participantId, 'worker')}-${randomBytes(4).toString('hex')}`,
        );
        fs.mkdirSync(dirname(stagingPath), { recursive: true });
        const stageAdd = await runGit(lease.rootCwd, ['worktree', 'add', '--detach', stagingPath, 'HEAD']);
        if (stageAdd.exitCode !== 0) {
          throw new CoordError(
            'WORKTREE_UNAVAILABLE',
            `failed to create dry-run staging worktree: ${stageAdd.stderr.trim()}`,
          );
        }
        try {
          const outcome = await runIntegrationStrategy(stagingPath, lease, {
            strategy: mergeStrategy,
            keepConflict: false,
          });
          return { ...outcome, dryRun: true };
        } finally {
          await runGit(lease.rootCwd, ['worktree', 'remove', '--force', stagingPath]);
          await runGit(lease.rootCwd, ['worktree', 'prune']);
          fs.rmSync(stagingPath, { recursive: true, force: true });
        }
      }

      const outcome = await runIntegrationStrategy(lease.rootCwd, lease, {
        strategy: mergeStrategy,
        ...(integrateOpts.keepConflict !== undefined ? { keepConflict: integrateOpts.keepConflict } : {}),
      });
      if (outcome.status === 'conflict') {
        return outcome;
      }

      if (integrateOpts.keepWorktree !== true) {
        await cleanupWorktree(lease);
      }
      return outcome;
    });
  };

  const discard: WorkspacePort['discard'] = async (lease) => {
    await withRootLock(lease.rootCwd, () => cleanupWorktree(lease));
  };

  return { create, diff, integrate, discard };
}
