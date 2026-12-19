/**
 * P6 — Workspace Lease.
 *
 * Optional isolated git worktree per participant with path-containment guards,
 * dirty-parent propagation, base-relative diffs (committed + uncommitted),
 * serialized integration (`merge | patch | cherry-pick | discard`), and
 * automatic cleanup on clean landing.
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Cause, Duration, Effect, Exit, Option } from 'effect';
import {
  GitOutputExceededError,
  type GitRunFailure,
  GitSpawnError,
  GitTimeoutError,
  gitFailureToCoordError,
} from './errors.ts';
import { newWorkspaceId } from './ids.ts';
import type { JournalService } from './journal.ts';
import type { CoordStore } from './store.ts';
import { CoordError, type WorkspaceLease, type WorkspacePort } from './types.ts';

export interface GitRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface GitRunner {
  run(cwd: string, args: readonly string[], opts?: { readonly input?: string }): Promise<GitRunResult>;
}

export interface WorkspaceServiceOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly git?: GitRunner;
  readonly now?: () => number;
}

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const SEEDED_SKILL_REL = '.agents/skills/dirijen-agent/SKILL.md';
const GIT_IDENTITY_ARGS = [
  '-c',
  'user.name=Dirijen Coordinator',
  '-c',
  'user.email=coord@example.com',
  '-c',
  'commit.gpgsign=false',
] as const;

/**
 * Run one git command as a scoped Effect.
 *
 * The child process is an acquired resource: its finalizer SIGKILLs it if it is
 * still alive, so timeout, output overflow, and caller interruption all tear
 * the subprocess down through one path instead of hand-rolled `settled` flags.
 */
export function runGitEffect(
  cwd: string,
  args: readonly string[],
  opts?: { readonly input?: string; readonly timeoutMs?: number; readonly maxOutputBytes?: number },
): Effect.Effect<GitRunResult, GitRunFailure> {
  const command = args[0] ?? '';
  const timeoutMs = opts?.timeoutMs ?? GIT_TIMEOUT_MS;
  const limitBytes = opts?.maxOutputBytes ?? GIT_MAX_OUTPUT_BYTES;
  const acquireChild = Effect.acquireRelease(
    Effect.sync(() => spawn('git', [...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })),
    (child) =>
      Effect.sync(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }),
  );
  return Effect.gen(function* () {
    const child = yield* acquireChild;
    return yield* Effect.callback<GitRunResult, GitRunFailure>((resume) => {
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let totalBytes = 0;
      const onData = (target: Buffer[]) => (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > limitBytes) {
          resume(Effect.fail(new GitOutputExceededError({ limitBytes })));
          return;
        }
        target.push(chunk);
      };
      child.stdout.on('data', onData(outChunks));
      child.stderr.on('data', onData(errChunks));
      child.on('error', (cause) => resume(Effect.fail(new GitSpawnError({ command, cause }))));
      child.on('close', (code) => {
        resume(
          Effect.succeed({
            stdout: Buffer.concat(outChunks).toString('utf8'),
            stderr: Buffer.concat(errChunks).toString('utf8'),
            exitCode: code ?? 1,
          }),
        );
      });
      child.stdin.on('error', () => undefined);
      if (opts?.input !== undefined) child.stdin.write(opts.input);
      child.stdin.end();
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () => Effect.fail(new GitTimeoutError({ command, timeoutMs })),
    }),
    Effect.scoped,
  );
}

const DEFAULT_GIT_RUNNER: GitRunner = {
  async run(cwd, args, opts) {
    const exit = await Effect.runPromiseExit(runGitEffect(cwd, args, opts));
    if (Exit.isSuccess(exit)) return exit.value;
    const expected = Cause.findErrorOption(exit.cause);
    if (Option.isSome(expected)) throw gitFailureToCoordError(expected.value);
    throw Cause.squash(exit.cause);
  },
};

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/\.{2,}/g, '.');
  return cleaned || 'worker';
}

function ensureInside(parent: string, child: string): void {
  const rel = relative(parent, child);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new CoordError('WORKTREE_UNAVAILABLE', `worktree path '${child}' escapes '${parent}'`);
  }
}

async function ensureDirijenExcluded(git: GitRunner, repoRoot: string): Promise<void> {
  const commonRes = await git.run(repoRoot, ['rev-parse', '--git-common-dir']);
  if (commonRes.exitCode !== 0) return;
  const rawCommon = commonRes.stdout.trim();
  const commonDir = isAbsolute(rawCommon) ? rawCommon : resolve(repoRoot, rawCommon);
  const excludePath = join(commonDir, 'info', 'exclude');
  mkdirSync(dirname(excludePath), { recursive: true });
  const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : '';
  const lines = existing.split(/\r?\n/);
  if (!lines.some((line) => line.trim() === '.dirijen/' || line.trim() === '.dirijen')) {
    const prefix = existing !== '' && !existing.endsWith('\n') ? '\n' : '';
    writeFileSync(excludePath, `${existing}${prefix}.dirijen/\n`, 'utf8');
  }
}

export function createWorkspaceService(opts: WorkspaceServiceOptions): WorkspacePort {
  const { store, journal } = opts;
  const git = opts.git ?? DEFAULT_GIT_RUNNER;
  const now = opts.now ?? (() => Date.now());
  const integrateLocks = new Map<string, Promise<unknown>>();

  const withRootLock = async <T>(rootCwd: string, fn: () => Promise<T>): Promise<T> => {
    const key = resolve(rootCwd);
    const prev = integrateLocks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    integrateLocks.set(key, next);
    try {
      return await next;
    } finally {
      if (integrateLocks.get(key) === next) {
        integrateLocks.delete(key);
      }
    }
  };

  const cleanupWorktree = async (lease: WorkspaceLease): Promise<void> => {
    if (existsSync(lease.worktreePath)) {
      await git.run(lease.rootCwd, ['worktree', 'remove', '--force', lease.worktreePath]);
    }
    await git.run(lease.rootCwd, ['worktree', 'prune']);
    if (!lease.branch.startsWith('dirijen/readonly/')) {
      await git.run(lease.rootCwd, ['branch', '-D', lease.branch]);
    }
  };

  const listWorktreeUntracked = async (worktreePath: string, seededSkillPath?: string): Promise<string[]> => {
    const statusRes = await git.run(worktreePath, ['status', '--porcelain=v1', '-uall']);
    if (statusRes.exitCode !== 0) return [];
    const excludedSkill = seededSkillPath;
    const untracked: string[] = [];
    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (!line.startsWith('?? ')) continue;
      const path = line.slice(3).trim();
      if (path === '' || path.startsWith('.dirijen/')) continue;
      if (excludedSkill !== undefined && path === excludedSkill) continue;
      untracked.push(path);
    }
    return untracked;
  };

  const snapshotWorktreeIfDirty = async (lease: WorkspaceLease): Promise<void> => {
    const persisted = store.getWorkspaceByParticipant(lease.participantId);
    const seededSkillPath = lease.seededSkillPath ?? persisted?.seededSkillPath;
    const untracked = await listWorktreeUntracked(lease.worktreePath, seededSkillPath);
    const trackedDirty = await git.run(lease.worktreePath, ['diff', '--name-only', 'HEAD']);
    if (untracked.length === 0 && trackedDirty.stdout.trim() === '') return;

    const addRes = await git.run(lease.worktreePath, ['add', '-A']);
    if (addRes.exitCode !== 0) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `failed to stage worktree changes before snapshot: ${addRes.stderr.trim() || addRes.stdout.trim()}`,
      );
    }
    if (seededSkillPath !== undefined) {
      const resetRes = await git.run(lease.worktreePath, ['reset', 'HEAD', '--', seededSkillPath]);
      if (resetRes.exitCode !== 0) {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          `failed to unstage seeded skill before snapshot commit: ${resetRes.stderr.trim() || resetRes.stdout.trim()}`,
        );
      }
    }
    const stagedCheck = await git.run(lease.worktreePath, ['diff', '--cached', '--quiet']);
    if (stagedCheck.exitCode !== 0) {
      const commitRes = await git.run(lease.worktreePath, [
        ...GIT_IDENTITY_ARGS,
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
    const topRes = await git.run(input.rootCwd, ['rev-parse', '--show-toplevel']);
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
        if (existsSync(srcLease.worktreePath)) {
          await snapshotWorktreeIfDirty(srcLease);
        }
        targetRef = srcLease.branch;
      }

      const headRes = await git.run(repoRoot, ['rev-parse', '--verify', `${targetRef}^{commit}`]);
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

      await ensureDirijenExcluded(git, repoRoot);

      const safeRootSegment = sanitizeSlug(input.rootId);
      const worktreeBase = resolve(repoRoot, '.dirijen', 'worktrees');
      const worktreeRoot = resolve(worktreeBase, safeRootSegment);
      ensureInside(worktreeBase, worktreeRoot);
      mkdirSync(worktreeRoot, { recursive: true });

      const baseSlug = sanitizeSlug(input.slug);
      let slug = baseSlug;
      for (let i = 2; existsSync(join(worktreeRoot, slug)) && i < 1000; i += 1) {
        slug = `${baseSlug}-${i}`;
      }

      const worktreePath = resolve(worktreeRoot, slug);
      ensureInside(worktreeRoot, worktreePath);

      const isReadonly = input.readonly === true;
      const branch = isReadonly
        ? `dirijen/readonly/${baseCommit.slice(0, 12)}`
        : `dirijen/coord/${safeRootSegment}/${slug}`;
      if (!isReadonly) {
        const checkBranch = await git.run(repoRoot, ['check-ref-format', '--branch', branch]);
        if (checkBranch.exitCode !== 0) {
          throw new CoordError('WORKTREE_UNAVAILABLE', `invalid branch name '${branch}'`);
        }
      }

      const addArgs = isReadonly
        ? ['worktree', 'add', '--detach', worktreePath, baseCommit]
        : ['worktree', 'add', '-b', branch, worktreePath, baseCommit];
      const addRes = await git.run(repoRoot, addArgs);
      if (addRes.exitCode !== 0) {
        throw new CoordError(
          'WORKTREE_UNAVAILABLE',
          `failed to create worktree '${worktreePath}': ${addRes.stderr.trim()}`,
        );
      }

      if (input.includeDirty === true && !isReadonly) {
        const dirtyDiff = await git.run(repoRoot, ['diff', '--binary', 'HEAD']);
        if (dirtyDiff.exitCode === 0 && dirtyDiff.stdout.trim() !== '') {
          const applyRes = await git.run(worktreePath, ['apply', '--binary', '--allow-empty'], {
            input: dirtyDiff.stdout,
          });
          if (applyRes.exitCode !== 0) {
            await git.run(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
            await git.run(repoRoot, ['worktree', 'prune']);
            await git.run(repoRoot, ['branch', '-D', branch]);
            throw new CoordError(
              'WORKTREE_UNAVAILABLE',
              `failed to apply parent dirty changes into worktree: ${applyRes.stderr.trim()}`,
            );
          }
        }
      }

      // Seed untracked dirijen-agent skill into worktree so child harnesses can discover it.
      const srcSkill = join(repoRoot, SEEDED_SKILL_REL);
      const dstSkill = join(worktreePath, SEEDED_SKILL_REL);
      let seededSkillPath: string | undefined;
      if (!isReadonly && existsSync(srcSkill) && !existsSync(dstSkill)) {
        mkdirSync(dirname(dstSkill), { recursive: true });
        copyFileSync(srcSkill, dstSkill);
        seededSkillPath = SEEDED_SKILL_REL;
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
    if (!existsSync(lease.worktreePath)) {
      throw new CoordError('WORKTREE_UNAVAILABLE', `worktree '${lease.worktreePath}' does not exist`);
    }
    const persisted = store.getWorkspaceByParticipant(lease.participantId);
    const seededSkillPath = lease.seededSkillPath ?? persisted?.seededSkillPath;
    const statRes = await git.run(lease.worktreePath, ['diff', '--stat', lease.baseCommit]);
    const patchRes =
      diffOpts.stat === true ? { stdout: '' } : await git.run(lease.worktreePath, ['diff', lease.baseCommit]);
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
      const res = await git.run(targetCwd, [
        ...GIT_IDENTITY_ARGS,
        'merge',
        '--no-verify',
        '--no-ff',
        lease.branch,
        '-m',
        `Merge ${lease.branch}`,
      ]);
      if (res.exitCode !== 0) {
        if (integrateOpts.keepConflict !== true) {
          await git.run(targetCwd, ['merge', '--abort']);
        }
        return { status: 'conflict', message: res.stderr.trim() || res.stdout.trim() };
      }
      return { status: 'integrated' };
    }
    if (integrateOpts.strategy === 'cherry-pick') {
      const range = `${lease.baseCommit}..${lease.branch}`;
      const revList = await git.run(targetCwd, ['rev-list', '--reverse', range]);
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
        const res = await git.run(targetCwd, [...GIT_IDENTITY_ARGS, 'cherry-pick', ...commits]);
        if (res.exitCode !== 0) {
          if (integrateOpts.keepConflict !== true) {
            await git.run(targetCwd, ['cherry-pick', '--abort']);
          }
          return { status: 'conflict', message: res.stderr.trim() || res.stdout.trim() };
        }
      }
      return { status: 'integrated' };
    }
    const patch = await git.run(targetCwd, ['diff', '--binary', `${lease.baseCommit}..${lease.branch}`]);
    if (patch.exitCode !== 0) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `failed to generate patch from ${lease.branch}: ${patch.stderr.trim()}`,
      );
    }
    if (patch.stdout.trim() !== '') {
      if (integrateOpts.keepConflict !== true) {
        const checkRes = await git.run(targetCwd, ['apply', '--check', '--binary'], {
          input: patch.stdout,
        });
        if (checkRes.exitCode !== 0) {
          return { status: 'conflict', message: checkRes.stderr.trim() || checkRes.stdout.trim() };
        }
      }
      const applyRes = await git.run(targetCwd, ['apply', '--3way', '--binary'], {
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

      if (lease.branch.startsWith('dirijen/readonly/')) {
        throw new CoordError('INVALID_STATE', 'cannot integrate a readonly inspection worktree');
      }

      if (!existsSync(lease.worktreePath)) {
        throw new CoordError('WORKTREE_UNAVAILABLE', `worktree '${lease.worktreePath}' does not exist`);
      }

      // Fail fast if root repo is already mid-merge/rebase/cherry-pick (for real integrates).
      if (integrateOpts.dryRun !== true) {
        for (const ref of ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD']) {
          const mid = await git.run(lease.rootCwd, ['rev-parse', '-q', '--verify', ref]);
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
          '.dirijen',
          'staging',
          `${sanitizeSlug(lease.participantId)}-${randomBytes(4).toString('hex')}`,
        );
        mkdirSync(dirname(stagingPath), { recursive: true });
        const stageAdd = await git.run(lease.rootCwd, ['worktree', 'add', '--detach', stagingPath, 'HEAD']);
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
          await git.run(lease.rootCwd, ['worktree', 'remove', '--force', stagingPath]);
          await git.run(lease.rootCwd, ['worktree', 'prune']);
          rmSync(stagingPath, { recursive: true, force: true });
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
