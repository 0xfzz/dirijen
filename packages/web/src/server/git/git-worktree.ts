/**
 * Read-only git worktree discovery for `@dirijen/web`.
 *
 * Inspects a workspace's folders with `git worktree list --porcelain` so any
 * linked worktree belonging to the same repository is exposed cleanly as a
 * subworkspace and sessions started inside a worktree stay grouped under their
 * parent workspace.
 */

import { basename, dirname, join, resolve } from 'node:path';
import { CoordError, createRepositoryLock, type RepositoryLock } from '@dirijen/coordination';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { errorMessage } from '@dirijen/protocol';
import type { Subworkspace } from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import {
  COORD_BRANCH_PREFIX,
  COORD_WORKTREE_DIR_NAME,
  WORKSPACE_DIR_NAME,
} from '../plugins/host-resources.ts';
import { defaultGitRunner, type GitRunner } from './git-runner.ts';

const GIT_TIMEOUT_MS = 2500;

/** Policy for hiding ephemeral coordination worktrees from subworkspace lists. */
export interface WorktreeFilterPolicy {
  /** Directory segments under a repo root holding ephemeral worktrees. */
  readonly worktreeDirSegments?: readonly string[];
  /** Branch prefixes owned by coordination and hidden by default. */
  readonly ignoredBranchPrefixes?: readonly string[];
}

const DEFAULT_WORKTREE_FILTER: {
  readonly worktreeDirSegments: readonly string[];
  readonly ignoredBranchPrefixes: readonly string[];
} = {
  worktreeDirSegments: [WORKSPACE_DIR_NAME, COORD_WORKTREE_DIR_NAME],
  ignoredBranchPrefixes: [COORD_BRANCH_PREFIX],
};

function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter((segment) => segment !== '');
}

function isInsideWorktreeDir(cwd: string, segments: readonly string[]): boolean {
  if (segments.length === 0) return false;
  const parts = pathSegments(cwd).map((part) => part.toLowerCase());
  const target = segments.map((part) => part.toLowerCase());
  for (let i = 0; i <= parts.length - target.length - 1; i += 1) {
    let matches = true;
    for (let j = 0; j < target.length; j += 1) {
      if (parts[i + j] !== target[j]) {
        matches = false;
        break;
      }
    }
    if (matches) return i + target.length < parts.length;
  }
  return false;
}

/** True when a linked worktree is ephemeral coordination state. */
export function isEphemeralWorktree(
  worktree: { readonly cwd: string; readonly branch?: string },
  policy: WorktreeFilterPolicy = {},
): boolean {
  const dirSegments = policy.worktreeDirSegments ?? DEFAULT_WORKTREE_FILTER.worktreeDirSegments;
  const branchPrefixes = policy.ignoredBranchPrefixes ?? DEFAULT_WORKTREE_FILTER.ignoredBranchPrefixes;
  if (isInsideWorktreeDir(worktree.cwd, dirSegments)) return true;
  if (worktree.branch === undefined) return false;
  return branchPrefixes.some((prefix) => worktree.branch?.startsWith(prefix) ?? false);
}

export async function execGitStdout(
  cwd: string | undefined,
  args: readonly string[],
  opts?: { readonly timeoutMs?: number; readonly maxBytes?: number; readonly runner?: GitRunner },
): Promise<string> {
  const runner = opts?.runner ?? defaultGitRunner;
  const res = await runner.exec(cwd, args, {
    timeoutMs: opts?.timeoutMs ?? GIT_TIMEOUT_MS,
    ...(opts?.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
  });
  if (!res.ok) throw new Error(res.message);
  if (res.exitCode !== 0) {
    throw new Error(res.stderr.trim() || `git ${args[0] ?? ''} exited with status ${res.exitCode}`);
  }
  return res.stdout;
}

export interface DiscoveredWorktree {
  cwd: string;
  repoRoot: string;
  name: string;
  branch?: string;
  detached?: boolean;
  isMainWorktree: boolean;
}

export function folderLabel(dir: string): string {
  return basename(dir) || dir;
}

/**
 * Parse `git worktree list --porcelain` output into normalized worktree records.
 * Skips bare entries so every returned worktree corresponds to a usable folder.
 */
export function parseWorktreePorcelain(output: string): DiscoveredWorktree[] {
  const blocks = output
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '');

  interface RawEntry {
    cwd: string;
    branch?: string;
    detached: boolean;
    bare: boolean;
  }

  const raw: RawEntry[] = [];
  for (const block of blocks) {
    let cwd: string | undefined;
    let branch: string | undefined;
    let detached = false;
    let bare = false;

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) {
        const value = line.slice('worktree '.length).trim();
        if (value !== '') cwd = resolve(value);
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'detached') {
        detached = true;
      } else if (line === 'bare') {
        bare = true;
      }
    }

    if (cwd !== undefined && !bare) {
      raw.push({
        cwd,
        ...(branch !== undefined ? { branch } : {}),
        detached,
        bare,
      });
    }
  }

  const [mainEntry] = raw;
  if (!mainEntry) return [];
  const repoRoot = mainEntry.cwd;

  return raw.map((entry, index) => {
    const isMainWorktree = index === 0;
    const name = !isMainWorktree && entry.branch ? entry.branch : folderLabel(entry.cwd);
    return {
      cwd: entry.cwd,
      repoRoot,
      name,
      ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
      ...(entry.detached ? { detached: true } : {}),
      isMainWorktree,
    };
  });
}

/**
 * Discover git worktrees associated with `dir`.
 * Returns an empty array when `dir` is missing or not inside a git repository.
 */
export async function inspectGitWorktrees(
  dir: string,
  runner: GitRunner = defaultGitRunner,
): Promise<DiscoveredWorktree[]> {
  const normalized = resolve(dir);
  try {
    const stdout = await execGitStdout(normalized, ['worktree', 'list', '--porcelain'], { runner });
    return parseWorktreePorcelain(stdout);
  } catch {
    return [];
  }
}

export type WorktreeMemo = Map<string, Promise<DiscoveredWorktree[]>>;

export function inspectGitWorktreesMemoized(
  dir: string,
  memo: WorktreeMemo,
  runner: GitRunner = defaultGitRunner,
): Promise<DiscoveredWorktree[]> {
  const normalized = resolve(dir);
  const existing = memo.get(normalized);
  if (existing !== undefined) return existing;
  const pending = inspectGitWorktrees(normalized, runner);
  memo.set(normalized, pending);
  return pending;
}

export interface WorktreeDeps {
  readonly fs?: FileSystem;
  readonly runner?: GitRunner;
  /** Excludes other Dirijen processes while a repository's worktrees change. */
  readonly lock?: RepositoryLock;
}

/** An HTTP request cannot wait out a long integration held by another process. */
const LOCK_WAIT_MS = 15_000;

async function withRepositoryLock<T>(
  deps: WorktreeDeps,
  repoRoot: string,
  change: () => Promise<T>,
): Promise<T> {
  const lock =
    deps.lock ?? createRepositoryLock({ git: deps.runner ?? defaultGitRunner, waitMs: LOCK_WAIT_MS });
  try {
    return await lock(repoRoot, change);
  } catch (error) {
    if (error instanceof CoordError) throw new HttpError(409, 'INVALID_STATE', error.message);
    throw error;
  }
}

/**
 * Build the ordered list of subworkspaces for a workspace's explicit folders:
 * each explicit folder plus any discovered linked git worktrees of its repo.
 */
export async function resolveWorkspaceSubworkspaces(
  folders: readonly string[],
  memo: WorktreeMemo = new Map(),
  filter: WorktreeFilterPolicy = {},
  deps: { readonly runner?: GitRunner } = {},
): Promise<Subworkspace[]> {
  const normalizedFolders = folders.map((folder) => resolve(folder));
  const discoveredPerFolder = await Promise.all(
    normalizedFolders.map((folder) =>
      inspectGitWorktreesMemoized(folder, memo, deps.runner ?? defaultGitRunner),
    ),
  );

  const worktreesByCwd = new Map<string, DiscoveredWorktree>();
  for (const list of discoveredPerFolder) {
    for (const entry of list) {
      if (!worktreesByCwd.has(entry.cwd)) worktreesByCwd.set(entry.cwd, entry);
    }
  }

  const out: Subworkspace[] = [];
  const seen = new Set<string>();

  for (const [i, folder] of normalizedFolders.entries()) {
    const meta = worktreesByCwd.get(folder);
    if (!seen.has(folder)) {
      seen.add(folder);
      out.push({
        cwd: folder,
        name: folderLabel(folder),
        kind: meta && !meta.isMainWorktree ? 'worktree' : 'folder',
        ...(meta !== undefined
          ? {
              repoRoot: meta.repoRoot,
              ...(meta.branch !== undefined ? { branch: meta.branch } : {}),
              ...(meta.detached ? { detached: true } : {}),
              isMainWorktree: meta.isMainWorktree,
            }
          : {}),
      });
    }

    const repoWorktrees = discoveredPerFolder[i] ?? [];
    for (const wt of repoWorktrees) {
      if (seen.has(wt.cwd)) continue;
      if (isEphemeralWorktree(wt, filter)) continue;
      seen.add(wt.cwd);
      out.push({
        cwd: wt.cwd,
        name: wt.branch ?? folderLabel(wt.cwd),
        kind: wt.isMainWorktree ? 'folder' : 'worktree',
        repoRoot: wt.repoRoot,
        ...(wt.branch !== undefined ? { branch: wt.branch } : {}),
        ...(wt.detached ? { detached: true } : {}),
        isMainWorktree: wt.isMainWorktree,
      });
    }
  }

  return out;
}

function sanitizeWorktreeSlug(branch: string): string {
  const cleaned = branch
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'worktree';
}

/**
 * Create a new linked git worktree (and branch) adjacent to `repoDir`'s main
 * worktree root so parallel conversations stay isolated from one another.
 */
export async function createGitWorktree(
  repoDir: string,
  opts: { branch: string; baseBranch?: string },
  inspectFn: typeof inspectGitWorktrees = inspectGitWorktrees,
  deps: WorktreeDeps = {},
): Promise<DiscoveredWorktree> {
  const fs = deps.fs ?? nodeFileSystem;
  const runner = deps.runner ?? defaultGitRunner;
  const branch = opts.branch.trim();
  if (!branch) {
    throw new HttpError(400, 'INVALID_BODY', 'branch name cannot be empty');
  }

  const normalizedRepo = resolve(repoDir);
  const existing = await inspectGitWorktrees(normalizedRepo, runner);
  const [mainEntry] = existing;
  if (!mainEntry) {
    throw new HttpError(400, 'INVALID_BODY', `'${repoDir}' is not inside a git repository`);
  }

  try {
    await execGitStdout(undefined, ['check-ref-format', '--branch', branch], { runner });
  } catch {
    throw new HttpError(400, 'INVALID_BODY', `invalid git branch name: '${branch}'`);
  }

  const baseName = basename(mainEntry.repoRoot) || 'repo';
  const slug = sanitizeWorktreeSlug(branch);
  const parentDir = dirname(mainEntry.repoRoot);
  const targetPath = await withRepositoryLock(deps, mainEntry.repoRoot, async () => {
    let candidate = join(parentDir, `${baseName}--${slug}`);
    let suffix = 2;
    while ((await fs.stat(candidate).catch(() => null)) !== null) {
      candidate = join(parentDir, `${baseName}--${slug}-${suffix}`);
      suffix += 1;
    }

    // `--end-of-options` keeps a caller-supplied base ref from being read as a flag.
    const args = ['worktree', 'add', '-b', branch, '--end-of-options', candidate];
    if (opts.baseBranch?.trim()) args.push(opts.baseBranch.trim());

    try {
      await execGitStdout(mainEntry.repoRoot, args, { timeoutMs: 10_000, runner });
    } catch (error) {
      const detail = errorMessage(error);
      throw new HttpError(409, 'INVALID_STATE', `could not create git worktree '${branch}': ${detail}`);
    }
    return candidate;
  });

  const resolvedTarget = resolve(targetPath);
  const refreshed = await inspectFn(resolvedTarget, runner);
  const created = refreshed.find((entry) => entry.cwd === resolvedTarget);
  if (created) return created;

  return {
    cwd: resolvedTarget,
    repoRoot: mainEntry.repoRoot,
    name: branch,
    branch,
    isMainWorktree: false,
  };
}

/**
 * Remove a linked git worktree cleanly (refuses removing the main working tree).
 */
export async function removeGitWorktree(
  worktreeDir: string,
  force = false,
  deps: WorktreeDeps = {},
): Promise<string> {
  const runner = deps.runner ?? defaultGitRunner;
  const target = resolve(worktreeDir);
  const entries = await inspectGitWorktrees(target, runner);
  const entry = entries.find((item) => item.cwd === target);
  if (!entry) {
    throw new HttpError(404, 'INVALID_BODY', `'${worktreeDir}' is not a registered git worktree`);
  }
  if (entry.isMainWorktree) {
    throw new HttpError(400, 'INVALID_BODY', 'cannot remove the primary git working tree');
  }

  const args = ['worktree', 'remove'];
  if (force) args.push('--force');
  args.push(target);

  await withRepositoryLock(deps, entry.repoRoot, async () => {
    try {
      await execGitStdout(entry.repoRoot, args, { timeoutMs: 10_000, runner });
    } catch (error) {
      const detail = errorMessage(error);
      throw new HttpError(
        409,
        'INVALID_STATE',
        `could not remove git worktree '${entry.name}': ${detail}`,
        force ? undefined : 'Commit or discard uncommitted changes first, or retry with force.',
      );
    }
  });
  return entry.repoRoot;
}
