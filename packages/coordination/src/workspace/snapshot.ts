/**
 * Commit a participant's uncommitted work to its branch so it can be integrated
 * or stacked, leaving out what the host put in the worktree.
 */
import { readContainedFile, sha256Hex } from '@dirijen/platform';
import { CoordError, type WorkspaceLease } from '../types.ts';
import { assertCommitIdentity, coAuthorTrailer, commit } from './commit.ts';
import type { WorkspaceConfig } from './config.ts';
import { gitMessage, nulList, type WorkspaceGit } from './git.ts';

/** Untracked, non-ignored files of a checkout, outside the coordination metadata directory. */
export async function listUntracked(
  git: WorkspaceGit,
  cwd: string,
  excludedDirs: readonly string[],
): Promise<string[]> {
  const result = await git(cwd, [
    'ls-files',
    '-o',
    '--exclude-standard',
    '-z',
    '--',
    '.',
    ...excludedDirs.map((dir) => `:(exclude)${dir}`),
  ]);
  return result.exitCode === 0 ? nulList(result.stdout) : [];
}

/** Carried work that still matches its source, without following links the participant made. */
export async function isUnchanged(worktreePath: string, path: string, digest: string): Promise<boolean> {
  const content = await readContainedFile(worktreePath, path).catch(() => null);
  return content !== null && sha256Hex(content) === digest;
}

/** Paths that must not be committed on the participant's behalf. */
export async function heldBackPaths(lease: WorkspaceLease): Promise<string[]> {
  const held = lease.seededSkillPath === undefined ? [] : [lease.seededSkillPath];
  for (const { path, digest } of lease.provisioned ?? []) {
    if (digest === undefined || (await isUnchanged(lease.worktreePath, path, digest))) held.push(path);
  }
  return held;
}

export interface SnapshotDeps {
  readonly git: WorkspaceGit;
  readonly config: WorkspaceConfig;
  readonly configArgs: readonly string[];
  /** Who the snapshot credits besides the configured identity. */
  readonly labelFor: (lease: WorkspaceLease) => string;
}

async function stage(git: WorkspaceGit, lease: WorkspaceLease, held: readonly string[]): Promise<void> {
  const added = await git(lease.worktreePath, ['add', '-A']);
  if (added.exitCode !== 0) {
    throw new CoordError(
      'WORKTREE_UNAVAILABLE',
      `failed to stage worktree changes before snapshot: ${gitMessage(added)}`,
    );
  }
  if (held.length === 0) return;
  const reset = await git(
    lease.worktreePath,
    ['--literal-pathspecs', 'reset', '-q', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'],
    { input: held.join('\0') },
  );
  if (reset.exitCode !== 0) {
    throw new CoordError(
      'WORKTREE_UNAVAILABLE',
      `failed to unstage host-provided files before snapshot: ${gitMessage(reset)}`,
    );
  }
}

/**
 * The snapshot skips hooks: it runs inside the participant's own worktree, whose
 * hook files the participant controls. Hooks run on the integration commit.
 */
export async function snapshotWorktree(deps: SnapshotDeps, lease: WorkspaceLease): Promise<void> {
  const { git, config, configArgs } = deps;
  const held = await heldBackPaths(lease);
  const untracked = (await listUntracked(git, lease.worktreePath, [config.metadataDir])).filter(
    (path) => !held.includes(path),
  );
  const tracked = await git(lease.worktreePath, ['diff', '--name-only', 'HEAD']);
  if (untracked.length === 0 && tracked.stdout.trim() === '') return;

  await assertCommitIdentity(git, lease.worktreePath, configArgs);
  await stage(git, lease, held);
  const staged = await git(lease.worktreePath, ['diff', '--cached', '--quiet']);
  if (staged.exitCode === 0) return;
  try {
    await commit(git, {
      cwd: lease.worktreePath,
      args: [
        '-m',
        `chore: snapshot ${lease.participantId}`,
        '-m',
        coAuthorTrailer(lease.participantId, deps.labelFor(lease)),
      ],
      configArgs,
      hooks: false,
      hooksInstalled: false,
      timeoutMs: config.commitTimeoutMs,
    });
  } catch (error) {
    await git(lease.worktreePath, ['reset', '-q']);
    throw error;
  }
}
