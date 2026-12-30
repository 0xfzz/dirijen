/**
 * Which files follow a worktree out of the source checkout: the approved `copy`
 * allowlist, and the untracked work of an `includeDirty` spawn.
 */
import { copyContainedFile } from '@dirijen/platform';
import { STATE_DIR_NAME } from '@dirijen/platform/config';
import { CoordError, type ProvisionedPath } from '../../types.ts';
import { gitMessage, nulList, type WorkspaceGit } from '../git.ts';
import { listUntracked } from '../snapshot.ts';

const MAX_PROVISIONED_FILES = 5_000;

export interface ProvisionResult {
  readonly provisioned: ProvisionedPath[];
  /** Matched files that were not copied because they lead outside the repository. */
  readonly rejected: string[];
}

/** Untracked files, ignored ones included, matching the allowlist. Git does the globbing. */
export async function listAllowlisted(
  git: WorkspaceGit,
  checkout: string,
  patterns: readonly string[],
  metadataDir: string,
): Promise<string[]> {
  if (patterns.length === 0) return [];
  const result = await git(checkout, [
    'ls-files',
    '-o',
    '-z',
    '--',
    ...patterns.map((pattern) => `:(glob)${pattern}`),
    `:(exclude)${metadataDir}`,
  ]);
  if (result.exitCode !== 0) {
    throw new CoordError('INVALID_STATE', `could not match the copy allowlist: ${gitMessage(result)}`);
  }
  return nulList(result.stdout);
}

export const listCarried = (git: WorkspaceGit, cwd: string, metadataDir: string): Promise<string[]> =>
  listUntracked(git, cwd, [metadataDir, STATE_DIR_NAME]);

export interface CopyBatch {
  readonly sourceRoot: string;
  readonly targetRoot: string;
  readonly paths: readonly string[];
  /** Keep a content digest, so unchanged copies stay out of the participant's commits. */
  readonly carried: boolean;
}

/** Copy into `into`; files already present in the worktree are left as they are. */
export async function copyBatch(batch: CopyBatch, into: ProvisionResult): Promise<void> {
  if (into.provisioned.length + batch.paths.length > MAX_PROVISIONED_FILES) {
    throw new CoordError(
      'CAP_EXCEEDED',
      `refusing to copy more than ${MAX_PROVISIONED_FILES} files into a worktree`,
    );
  }
  for (const path of batch.paths) {
    const outcome = await copyContainedFile({
      sourceRoot: batch.sourceRoot,
      targetRoot: batch.targetRoot,
      path,
    });
    if (outcome.status === 'refused') into.rejected.push(path);
    if (outcome.status !== 'copied') continue;
    into.provisioned.push(batch.carried ? { path, digest: outcome.digest } : { path });
  }
}
