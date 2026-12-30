/**
 * P6 — Workspace Lease.
 *
 * Optional isolated git worktree per participant with path-containment guards,
 * environment provisioning, dirty-parent propagation, base-relative diffs
 * (committed + uncommitted), serialized integration (`merge | patch |
 * cherry-pick | discard`), and automatic cleanup on clean landing. Worktree
 * mutations hold the repository lock, so other hosts cannot interleave.
 */

import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  type ApprovalPins,
  createCliGitRunner,
  type GitRunner,
  sleep as platformSleep,
} from '@dirijen/platform';
import { sanitizeChildEnv } from './config/env-contract.ts';
import { newWorkspaceId } from './ids.ts';
import { type CoordinationFsPort, defaultCoordinationFs } from './io-ports.ts';
import type { JournalService } from './journal.ts';
import { createRepositoryLock, lockFilesFrom, type RepositoryLock } from './lock/repository-lock.ts';
import type { CoordStore } from './store.ts';
import { CoordError, type WorkspaceLease, type WorkspacePort } from './types.ts';
import { sanitizeSlug } from './validation/index.ts';
import { identityConfigArgs } from './workspace/commit.ts';
import { resolveWorkspaceConfig, type WorkspaceConfigOptions } from './workspace/config.ts';
import { createWorkspaceGit, type WorkspaceGit } from './workspace/git.ts';
import { assertNoMidOperation, type IntegrationDeps, integrateBranch } from './workspace/integration.ts';
import { pinWorktreeConfig } from './workspace/provision/approval.ts';
import { createProvisioner, type SetupOutcome } from './workspace/provision/provisioner.ts';
import type { SetupRunner } from './workspace/provision/setup.ts';
import { heldBackPaths, listUntracked, snapshotWorktree } from './workspace/snapshot.ts';

export * from './workspace/config.ts';
export { type GitRunResult, runGitEffect } from './workspace/git.ts';
export { WORKTREE_CONFIG_PATH } from './workspace/provision/worktree-config.ts';
export type { GitRunner };

export interface WorkspaceServiceOptions extends WorkspaceConfigOptions {
  readonly store: CoordStore;
  readonly journal: JournalService;
  readonly git?: GitRunner;
  readonly fs?: CoordinationFsPort;
  readonly now?: () => number;
  /** Operator approvals for `.dirijen/worktree.json`; without them no config is honoured. */
  readonly approvals?: ApprovalPins;
  /** Host environment for git and setup commands; Dirijen secrets are stripped. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly lock?: RepositoryLock;
  readonly runSetupCommand?: SetupRunner;
}

function ensureInside(parent: string, child: string): void {
  const rel = relative(parent, child);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new CoordError('WORKTREE_UNAVAILABLE', `worktree path '${child}' escapes '${parent}'`);
  }
}

async function ensureDirijenExcluded(
  git: WorkspaceGit,
  fs: CoordinationFsPort,
  repoRoot: string,
  metadataDir: string,
): Promise<void> {
  const commonRes = await git(repoRoot, ['rev-parse', '--git-common-dir']);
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

function workspaceRunner(opts: WorkspaceServiceOptions, timeoutMs: number, maxBytes: number): GitRunner {
  return (
    opts.git ??
    createCliGitRunner({
      timeoutMs,
      maxBytes,
      // Commit hooks run under this environment; they must not see host secrets.
      env: () => sanitizeChildEnv(opts.env ?? process.env, {}),
    })
  );
}

/**
 * Operator action behind `--trust-local-code`: pin the worktree config of `cwd`'s
 * repository. Returns what was allowed, to be shown to that operator.
 */
export async function approveWorktreeConfig(
  cwd: string,
  approvals: ApprovalPins,
  git?: GitRunner,
): Promise<string | null> {
  const config = resolveWorkspaceConfig();
  const runner = git ?? createCliGitRunner({ timeoutMs: config.gitTimeoutMs });
  const defaults = { timeoutMs: config.gitTimeoutMs, maxOutputBytes: config.gitMaxOutputBytes };
  const approved = await pinWorktreeConfig(createWorkspaceGit(runner, defaults), cwd, approvals);
  if (approved === null) return null;
  const { setup, copy, port } = approved.config;
  return `approved worktree config of ${approved.checkout}: setup ${JSON.stringify(setup)}, copy ${JSON.stringify(copy)}, port ${port?.base ?? 'none'}`;
}

export function createWorkspaceService(opts: WorkspaceServiceOptions): WorkspacePort {
  const { store, journal } = opts;
  const config = resolveWorkspaceConfig(opts);
  const runner = workspaceRunner(opts, config.gitTimeoutMs, config.gitMaxOutputBytes);
  const runGit = createWorkspaceGit(runner, {
    timeoutMs: config.gitTimeoutMs,
    maxOutputBytes: config.gitMaxOutputBytes,
  });
  const configArgs = identityConfigArgs(config.gitIdentity);
  const readonlyBranchPrefix = `${config.readonlyBranchPrefix}/`;
  const fs = opts.fs ?? defaultCoordinationFs;
  const now = opts.now ?? (() => Date.now());
  const withRootLock =
    opts.lock ??
    createRepositoryLock({
      git: runner,
      ...(opts.fs !== undefined ? { files: lockFilesFrom(opts.fs) } : {}),
    });
  const provisioner = createProvisioner({
    git: runGit,
    store,
    config,
    approvals: opts.approvals,
    env: opts.env ?? process.env,
    runSetupCommand: opts.runSetupCommand,
  });
  const labelFor = (lease: WorkspaceLease): string => {
    const participant = store.getParticipant(lease.participantId);
    return participant?.name ?? participant?.role ?? 'agent';
  };
  const snapshot = (lease: WorkspaceLease): Promise<void> =>
    snapshotWorktree(
      { git: runGit, config, configArgs, labelFor },
      // The caller's copy may predate the persisted provisioning record.
      { ...store.getWorkspaceByParticipant(lease.participantId), ...lease },
    );
  const integration: IntegrationDeps = {
    git: runGit,
    config,
    configArgs,
    labelFor,
    mkdirp: (path) => fs.mkdirSync(path, { recursive: true }),
    removeDir: (path) => fs.rmSync(path, { recursive: true, force: true }),
    sleep: platformSleep,
  };

  const removeWorktree = async (rootCwd: string, worktreePath: string, branch: string): Promise<void> => {
    if (fs.existsSync(worktreePath)) {
      await runGit(rootCwd, ['worktree', 'remove', '--force', worktreePath]);
    }
    await runGit(rootCwd, ['worktree', 'prune']);
    if (!branch.startsWith(readonlyBranchPrefix)) {
      await runGit(rootCwd, ['branch', '-D', branch]);
    }
  };
  const cleanupWorktree = (lease: WorkspaceLease): Promise<void> =>
    removeWorktree(lease.rootCwd, lease.worktreePath, lease.branch);

  type CreateInput = Parameters<WorkspacePort['create']>[0];

  const resolveBase = async (repoRoot: string, input: CreateInput, source?: WorkspaceLease) => {
    const targetRef = source?.branch ?? (input.baseRef?.trim() || 'HEAD');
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
    return headRes.stdout.trim();
  };

  /** The lease a stacked worktree builds on, with its uncommitted work committed. */
  const stackSource = async (input: CreateInput): Promise<WorkspaceLease | undefined> => {
    if (input.fromParticipantId === undefined) return undefined;
    const source = store.getWorkspaceByParticipant(input.fromParticipantId);
    if (source === null) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `source participant '${input.fromParticipantId}' has no workspace lease`,
      );
    }
    if (fs.existsSync(source.worktreePath)) await snapshot(source);
    return source;
  };

  const addWorktree = async (repoRoot: string, input: CreateInput, baseCommit: string) => {
    await ensureDirijenExcluded(runGit, fs, repoRoot, config.metadataDir);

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
    return { worktreePath, branch };
  };

  const applyDirtyChanges = async (repoRoot: string, worktreePath: string): Promise<void> => {
    const dirtyDiff = await runGit(repoRoot, ['diff', '--binary', 'HEAD']);
    if (dirtyDiff.exitCode !== 0 || dirtyDiff.stdout.trim() === '') return;
    const applyRes = await runGit(worktreePath, ['apply', '--binary', '--allow-empty'], {
      input: dirtyDiff.stdout,
    });
    if (applyRes.exitCode !== 0) {
      throw new CoordError(
        'WORKTREE_UNAVAILABLE',
        `failed to apply parent dirty changes into worktree: ${applyRes.stderr.trim()}`,
      );
    }
  };

  // Optional legacy seeding; disabled by default because skills are injected in memory.
  const seedSkill = (repoRoot: string, worktreePath: string): string | undefined => {
    const seedRel = config.seededSkillRel;
    if (seedRel === null || seedRel.trim() === '') return undefined;
    const srcSkill = join(repoRoot, seedRel);
    const dstSkill = join(worktreePath, seedRel);
    if (!fs.existsSync(srcSkill) || fs.existsSync(dstSkill)) return undefined;
    fs.mkdirSync(dirname(dstSkill), { recursive: true });
    fs.copyFileSync(srcSkill, dstSkill);
    return seedRel;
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
    const isReadonly = input.readonly === true;
    const includeDirty = input.includeDirty === true && !isReadonly;
    // Before anything is created, so an unapproved or malformed config leaves no trace.
    const plan = isReadonly ? null : await provisioner.plan(repoRoot);

    const { lease, rejected } = await withRootLock(repoRoot, async () => {
      const source = await stackSource(input);
      const baseCommit = await resolveBase(repoRoot, input, source);
      const { worktreePath, branch } = await addWorktree(repoRoot, input, baseCommit);
      try {
        if (includeDirty) await applyDirtyChanges(repoRoot, worktreePath);
        const seededSkillPath = isReadonly ? undefined : seedSkill(repoRoot, worktreePath);
        const populated = isReadonly
          ? { provisioned: [], rejected: [] }
          : await provisioner.populate(plan, {
              repoRoot,
              worktreePath,
              includeDirty,
              ...(source !== undefined ? { source } : {}),
            });
        const port = 'port' in populated ? populated.port : undefined;
        const created: WorkspaceLease = {
          id: newWorkspaceId(),
          participantId: input.participantId,
          rootCwd: repoRoot,
          worktreePath,
          branch,
          baseCommit,
          ...(seededSkillPath !== undefined ? { seededSkillPath } : {}),
          ...(port !== undefined ? { port } : {}),
          ...(populated.provisioned.length > 0 ? { provisioned: populated.provisioned } : {}),
          createdAt: now(),
          integratedAt: null,
        };
        store.putWorkspace(created);
        return { lease: created, rejected: populated.rejected };
      } catch (error) {
        await removeWorktree(repoRoot, worktreePath, branch);
        throw error;
      }
    });

    // Outside the lock: installing dependencies can take minutes.
    let setup: SetupOutcome;
    try {
      setup = await provisioner.setup({ plan, lease, includeDirty });
    } catch (error) {
      await withRootLock(repoRoot, () => cleanupWorktree(lease));
      throw error;
    }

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
        ...(lease.port !== undefined ? { port: lease.port } : {}),
        ...(setup !== 'none' ? { setup } : {}),
        ...(lease.provisioned !== undefined ? { copied: lease.provisioned.length } : {}),
        ...(rejected.length > 0 ? { rejected } : {}),
      },
    });

    return lease;
  };

  const diff: WorkspacePort['diff'] = async (lease, diffOpts = {}) => {
    if (!fs.existsSync(lease.worktreePath)) {
      throw new CoordError('WORKTREE_UNAVAILABLE', `worktree '${lease.worktreePath}' does not exist`);
    }
    const persisted = store.getWorkspaceByParticipant(lease.participantId);
    const statRes = await runGit(lease.worktreePath, ['diff', '--stat', lease.baseCommit]);
    const patchRes =
      diffOpts.stat === true ? { stdout: '' } : await runGit(lease.worktreePath, ['diff', lease.baseCommit]);
    const held = await heldBackPaths({ ...persisted, ...lease });
    const untracked = await listUntracked(runGit, lease.worktreePath, [config.metadataDir]);
    return {
      stat: statRes.stdout.trim(),
      patch: patchRes.stdout,
      untracked: untracked.filter((path) => !held.includes(path)),
    };
  };

  const integrate: WorkspacePort['integrate'] = async (lease, integrateOpts) => {
    return withRootLock(lease.rootCwd, async () => {
      const { strategy } = integrateOpts;
      const dryRun = integrateOpts.dryRun === true;
      if (strategy === 'discard') {
        if (!dryRun && integrateOpts.keepWorktree !== true) await cleanupWorktree(lease);
        return { status: 'discarded', ...(dryRun ? { dryRun: true } : {}) };
      }

      if (lease.branch.startsWith(readonlyBranchPrefix)) {
        throw new CoordError('INVALID_STATE', 'cannot integrate a readonly inspection worktree');
      }
      if (!fs.existsSync(lease.worktreePath)) {
        throw new CoordError('WORKTREE_UNAVAILABLE', `worktree '${lease.worktreePath}' does not exist`);
      }
      // Fail fast if root repo is already mid-merge/rebase/cherry-pick (for real integrates).
      if (!dryRun) await assertNoMidOperation(runGit, lease.rootCwd);

      await snapshot(lease);

      const outcome = await integrateBranch(integration, lease, {
        strategy,
        keepConflict: integrateOpts.keepConflict === true,
        dryRun,
      });
      if (dryRun) return { ...outcome, dryRun: true };
      if (outcome.status === 'integrated' && integrateOpts.keepWorktree !== true) {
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
