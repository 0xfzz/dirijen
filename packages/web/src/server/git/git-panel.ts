/**
 * Public read-only git facade for the web Changes panel.
 *
 * Composes the hardened git exec/parser/reader modules under
 * `server/git/`, owns the instance-scoped result cache (1s TTL + in-flight
 * coalescing), and resolves session git context. Runs git with hardened argv
 * (`shell: false`, `GIT_OPTIONAL_LOCKS=0`, `-c core.fsmonitor=false`,
 * `--no-ext-diff`, `--no-textconv`), enforces repo-root containment via
 * realpath, and caps output sizes.
 */

import { relative, resolve } from 'node:path';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type {
  GitPanelBlobOutcome,
  GitPanelHistoryOutcome,
  GitPanelPatchesOutcome,
  GitPanelScope,
  GitPanelSide,
  GitPanelStatusOutcome,
  SessionGitContext,
} from '@dirijen/web-sdk';
import { TtlCoalescingCache } from '../caches.ts';
import { readGitBlobUncached } from './git-panel-blob.ts';
import { GIT_PANEL_MAX_PATCH_PATHS, GLOBAL_SAFETY_ARGS, runGit } from './git-panel-exec.ts';
import { parsePorcelainBranchHeadersZ, parsePorcelainV2 } from './git-panel-parsers.ts';
import { readGitPatchesUncached } from './git-panel-patches.ts';
import { readGitHistoryUncached, readGitStatusUncached } from './git-panel-status.ts';
import { defaultGitRunner, type GitRunner } from './git-runner.ts';

export {
  GIT_PANEL_MAX_BLOB_BYTES,
  GIT_PANEL_MAX_FILES,
  GIT_PANEL_MAX_PATCH_BYTES,
  GIT_PANEL_MAX_PATCH_PATHS,
} from './git-panel-exec.ts';
export {
  type ParsedBranchHeaders,
  parseHistoryZ,
  parseNameStatusZ,
  parseNumstatZ,
  parsePorcelainBranchHeadersZ,
  parsePorcelainV2,
} from './git-panel-parsers.ts';

async function readGitContextUncached(
  cwd: string,
  runner: GitRunner = defaultGitRunner,
  fs: FileSystem = nodeFileSystem,
): Promise<SessionGitContext> {
  const normalizedCwd = resolve(cwd);
  const realCwd = await fs.realpath(normalizedCwd).catch(() => normalizedCwd);

  const [statusRes, revParseRes] = await Promise.all([
    runGit(runner, normalizedCwd, [...GLOBAL_SAFETY_ARGS, 'status', '--porcelain=v2', '--branch', '-z']),
    runGit(
      runner,
      normalizedCwd,
      [...GLOBAL_SAFETY_ARGS, 'rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir'],
      16 * 1024,
    ),
  ]);

  if (!statusRes.ok || statusRes.exitCode !== 0) {
    return { cwd: normalizedCwd, isGitRepo: false };
  }

  const headers = parsePorcelainBranchHeadersZ(statusRes.stdout);
  const changedCount = parsePorcelainV2(statusRes.stdout).filter(
    (entry) => entry.staged || entry.worktree || entry.untracked,
  ).length;

  let repoRoot: string | undefined;
  let relativeSubdir: string | undefined;
  let isLinkedWorktree: boolean | undefined;

  if (revParseRes.ok && revParseRes.exitCode === 0) {
    const lines = revParseRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const rawTop = lines[0];
    const rawGitDir = lines[1];
    const rawCommonDir = lines[2];

    if (rawTop !== undefined) {
      const resolvedTop = await fs
        .realpath(resolve(normalizedCwd, rawTop))
        .catch(() => resolve(normalizedCwd, rawTop));
      repoRoot = resolvedTop;
      const rel = relative(resolvedTop, realCwd).replace(/\\/g, '/');
      if (rel !== '' && !rel.startsWith('..')) {
        relativeSubdir = rel;
      }
    }
    if (rawGitDir !== undefined && rawCommonDir !== undefined) {
      const absGitDir = await fs
        .realpath(resolve(normalizedCwd, rawGitDir))
        .catch(() => resolve(normalizedCwd, rawGitDir));
      const absCommonDir = await fs
        .realpath(resolve(normalizedCwd, rawCommonDir))
        .catch(() => resolve(normalizedCwd, rawCommonDir));
      isLinkedWorktree = absGitDir !== absCommonDir;
    }
  }

  return {
    cwd: normalizedCwd,
    isGitRepo: true,
    ...(repoRoot !== undefined ? { repoRoot } : {}),
    ...(relativeSubdir !== undefined ? { relativeSubdir } : {}),
    branch: headers.branch,
    ...(headers.detached ? { detached: true } : {}),
    ...(headers.unborn ? { unborn: true } : {}),
    ...(headers.headShortSha !== undefined ? { headShortSha: headers.headShortSha } : {}),
    ...(headers.upstream !== undefined ? { upstream: headers.upstream } : {}),
    ...(headers.ahead !== undefined ? { ahead: headers.ahead } : {}),
    ...(headers.behind !== undefined ? { behind: headers.behind } : {}),
    changedCount,
    ...(isLinkedWorktree !== undefined ? { isLinkedWorktree } : {}),
  };
}

// --- Instance-scoped result cache: 1s TTL + in-flight coalescing -------------
//
// Concurrent panes asking for the same root+operation share one git spawn.
// The cache is owned by one injected `GitPanelReader` (created at the server
// composition root), never by module scope. It exposes an explicit
// `invalidateRoot`/`clear` seam for git-write events and tests. Only
// `state: 'ok'` outcomes are cached (transient git failures must retry
// immediately); `SessionGitContext` has no state discriminant and is always
// cacheable.
const GIT_PANEL_CACHE_TTL_MS = 1_000;

function isCacheableGitOutcome(value: unknown): boolean {
  if (value !== null && typeof value === 'object' && 'state' in value) {
    return (value as { readonly state: unknown }).state === 'ok';
  }
  return true;
}

function gitScopeKey(scope: GitPanelScope): string {
  return scope.mode === 'commit' ? `commit:${scope.commit ?? ''}` : 'uncommitted';
}

export interface GitPanelReaderOptions {
  readonly runner?: GitRunner;
  readonly fs?: FileSystem;
  /** Clock for cache TTL, injectable for tests. Default `Date.now`. */
  readonly now?: () => number;
  /** Cache TTL; default 1s. */
  readonly ttlMs?: number;
  /** Max settled cache entries; default 256. */
  readonly maxEntries?: number;
}

export interface GitPanelReader {
  history(root: string): Promise<GitPanelHistoryOutcome>;
  status(root: string, scope: GitPanelScope): Promise<GitPanelStatusOutcome>;
  patches(root: string, scope: GitPanelScope, paths: readonly string[]): Promise<GitPanelPatchesOutcome>;
  blob(root: string, side: GitPanelSide, path: string, scope: GitPanelScope): Promise<GitPanelBlobOutcome>;
  context(cwd: string): Promise<SessionGitContext>;
  /** Drop every cached outcome for one repository root (git write seam). */
  invalidateRoot(root: string): void;
  /** Drop every cached outcome across roots. */
  clear(): void;
}

export function createGitPanelReader(options: GitPanelReaderOptions = {}): GitPanelReader {
  const runner = options.runner ?? defaultGitRunner;
  const fs = options.fs ?? nodeFileSystem;
  const cache = new TtlCoalescingCache<unknown>({
    ttlMs: options.ttlMs ?? GIT_PANEL_CACHE_TTL_MS,
    maxEntries: options.maxEntries ?? 256,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const rootPrefix = (root: string): string => `${resolve(root)}\0`;

  return {
    history(root) {
      return cache.getOrLoad(`${rootPrefix(root)}history`, () => readGitHistoryUncached(root, runner), {
        cacheResult: isCacheableGitOutcome,
      }) as Promise<GitPanelHistoryOutcome>;
    },
    status(root, scope) {
      return cache.getOrLoad(
        `${rootPrefix(root)}status\0${gitScopeKey(scope)}`,
        () => readGitStatusUncached(root, scope, runner),
        { cacheResult: isCacheableGitOutcome },
      ) as Promise<GitPanelStatusOutcome>;
    },
    patches(root, scope, paths) {
      const effectivePaths = paths.slice(0, GIT_PANEL_MAX_PATCH_PATHS);
      return cache.getOrLoad(
        `${rootPrefix(root)}patch\0${gitScopeKey(scope)}\0${effectivePaths.join('\0')}`,
        () => readGitPatchesUncached(root, scope, paths, runner, fs),
        { cacheResult: isCacheableGitOutcome },
      ) as Promise<GitPanelPatchesOutcome>;
    },
    blob(root, side, path, scope) {
      return cache.getOrLoad(
        `${rootPrefix(root)}blob\0${side}\0${gitScopeKey(scope)}\0${path}`,
        () => readGitBlobUncached(root, side, path, scope, runner, fs),
        { cacheResult: isCacheableGitOutcome },
      ) as Promise<GitPanelBlobOutcome>;
    },
    context(cwd) {
      return cache.getOrLoad(`${rootPrefix(cwd)}context`, () => readGitContextUncached(cwd, runner, fs), {
        cacheResult: isCacheableGitOutcome,
      }) as Promise<SessionGitContext>;
    },
    invalidateRoot(root) {
      cache.invalidatePrefix(rootPrefix(root));
    },
    clear() {
      cache.clear();
    },
  };
}

export interface GitPanelReadOptions {
  readonly fs?: FileSystem;
  /** Shared host reader (binds runner/fs/cache); when set bypasses uncached path. */
  readonly reader?: GitPanelReader;
}

export async function readGitHistory(
  root: string,
  runner: GitRunner = defaultGitRunner,
  options: GitPanelReadOptions = {},
): Promise<GitPanelHistoryOutcome> {
  if (options.reader !== undefined) return options.reader.history(root);
  return readGitHistoryUncached(root, runner);
}

export async function readGitStatus(
  root: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
  options: GitPanelReadOptions = {},
): Promise<GitPanelStatusOutcome> {
  if (options.reader !== undefined) return options.reader.status(root, scope);
  return readGitStatusUncached(root, scope, runner);
}

export async function readGitPatches(
  root: string,
  scope: GitPanelScope,
  paths: readonly string[],
  runner: GitRunner = defaultGitRunner,
  options: GitPanelReadOptions = {},
): Promise<GitPanelPatchesOutcome> {
  if (options.reader !== undefined) return options.reader.patches(root, scope, paths);
  return readGitPatchesUncached(root, scope, paths, runner, options.fs);
}

export async function readGitBlob(
  root: string,
  side: GitPanelSide,
  path: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
  options: GitPanelReadOptions = {},
): Promise<GitPanelBlobOutcome> {
  if (options.reader !== undefined) return options.reader.blob(root, side, path, scope);
  return readGitBlobUncached(root, side, path, scope, runner, options.fs);
}

export async function readGitContext(
  cwd: string,
  runner: GitRunner = defaultGitRunner,
  options: GitPanelReadOptions = {},
): Promise<SessionGitContext> {
  if (options.reader !== undefined) return options.reader.context(cwd);
  return readGitContextUncached(cwd, runner, options.fs);
}
