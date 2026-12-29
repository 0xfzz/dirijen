/**
 * Shared hardened git exec, safety argv, size caps, and repo-root containment
 * helpers for the web Changes panel git readers.
 */

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { type GitPanelScope, isCommitSha, isRepoPath } from '@dirijen/web-sdk';
import { resolveWithinRoot } from '../files/files-policy.ts';
import { isPathInside } from '../files/fs-safety.ts';
import type { GitExecResult, GitRunner } from './git-runner.ts';

export const GLOBAL_SAFETY_ARGS: readonly string[] = ['-c', 'core.fsmonitor=false'];
export const GIT_PANEL_SAFETY_ARGS: readonly string[] = ['--no-ext-diff', '--no-textconv'];

export const GIT_PANEL_MAX_FILES = 300;
export const GIT_PANEL_MAX_PATCH_BYTES = 512 * 1024;
export const GIT_PANEL_MAX_BLOB_BYTES = 1024 * 1024;
export const GIT_PANEL_MAX_PATCH_PATHS = 40;
const GIT_TIMEOUT_MS = 4_000;

/** The scope's commit, only when it is a well-formed SHA. */
export function commitRevision(scope: GitPanelScope): string | undefined {
  return scope.commit !== undefined && isCommitSha(scope.commit) ? scope.commit : undefined;
}

/**
 * Pass a revision so git can never read it as a flag (e.g. `--output=<file>`).
 * Place after every option: git treats all later arguments as non-options.
 */
export function revisionArgs(revision: string): readonly string[] {
  return ['--end-of-options', revision];
}

export function runGit(
  runner: GitRunner,
  cwd: string,
  args: readonly string[],
  maxBytes = GIT_PANEL_MAX_PATCH_BYTES,
): Promise<GitExecResult> {
  return runner.exec(cwd, args, {
    timeoutMs: GIT_TIMEOUT_MS,
    maxBytes,
  });
}

export async function resolveContained(
  root: string,
  path: string,
  fs: FileSystem = nodeFileSystem,
): Promise<string | undefined> {
  if (!isRepoPath(path)) return undefined;
  const base = await fs.realpath(root).catch(() => undefined);
  if (base === undefined) return undefined;
  const candidate = resolveWithinRoot(root, path);
  if (candidate === null) return undefined;
  const real = await fs.realpath(candidate).catch(() => candidate);
  if (!isPathInside(base, real)) return undefined;
  return candidate;
}

export function isNotGitRepo(stderr: string): boolean {
  return /not a git repository/i.test(stderr);
}

export function isUnbornHead(stderr: string): boolean {
  return /does not have any commits yet|ambiguous argument 'HEAD'|bad revision 'HEAD'|unknown revision/i.test(
    stderr,
  );
}
