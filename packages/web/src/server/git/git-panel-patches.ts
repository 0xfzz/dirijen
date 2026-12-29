/**
 * Read-only git patch fragment queries for the web Changes panel.
 */

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import {
  type GitPanelPatchesOutcome,
  type GitPanelPatchFragment,
  type GitPanelPatchOutcome,
  type GitPanelScope,
  isRepoPath,
} from '@dirijen/web-sdk';
import {
  commitRevision,
  GIT_PANEL_MAX_PATCH_BYTES,
  GIT_PANEL_MAX_PATCH_PATHS,
  GIT_PANEL_SAFETY_ARGS,
  GLOBAL_SAFETY_ARGS,
  isUnbornHead,
  resolveContained,
  revisionArgs,
  runGit,
} from './git-panel-exec.ts';
import { capPatch, type Numstat, parseNumstatZ, parsePorcelainV2 } from './git-panel-parsers.ts';
import { readNumstat } from './git-panel-status.ts';
import { defaultGitRunner, type GitRunner } from './git-runner.ts';

const PATCH_READ_CONCURRENCY = 6;

async function readUntrackedSet(
  runner: GitRunner,
  root: string,
  paths: readonly string[],
): Promise<Set<string>> {
  const safePaths = paths.filter((p) => isRepoPath(p));
  if (safePaths.length === 0) return new Set();
  const res = await runGit(
    runner,
    root,
    [...GLOBAL_SAFETY_ARGS, 'status', '--porcelain=v2', '-z', '--', ...safePaths],
    256 * 1024,
  );
  if (!res.ok || res.exitCode !== 0) return new Set();
  return new Set(
    parsePorcelainV2(res.stdout)
      .filter((row) => row.untracked)
      .map((row) => row.path),
  );
}

async function readSinglePatch(
  runner: GitRunner,
  root: string,
  scope: GitPanelScope,
  path: string,
  counts: Map<string, Numstat>,
  knownUntracked?: ReadonlySet<string>,
  fs: FileSystem = nodeFileSystem,
): Promise<GitPanelPatchOutcome> {
  const commit = commitRevision(scope);
  const contained = await resolveContained(root, path, fs);
  if (contained === undefined) {
    return { state: 'error', code: 'unsafe-path', message: 'path is outside the session root' };
  }
  if (counts.get(path)?.binary === true) return { state: 'binary' };

  const untracked =
    scope.mode === 'uncommitted' &&
    (knownUntracked !== undefined
      ? knownUntracked.has(path)
      : (await readUntrackedSet(runner, root, [path])).has(path));
  let args: string[];
  if (untracked) {
    args = [
      ...GLOBAL_SAFETY_ARGS,
      'diff',
      '--no-index',
      '--no-color',
      ...GIT_PANEL_SAFETY_ARGS,
      '--',
      '/dev/null',
      path,
    ];
  } else if (commit !== undefined && scope.mode === 'commit') {
    args = [
      ...GLOBAL_SAFETY_ARGS,
      'show',
      '--format=',
      '--no-color',
      '-M',
      '-U3',
      ...GIT_PANEL_SAFETY_ARGS,
      ...revisionArgs(commit),
      '--',
      path,
    ];
  } else {
    args = [
      ...GLOBAL_SAFETY_ARGS,
      'diff',
      '--no-color',
      '-M',
      '-U3',
      'HEAD',
      ...GIT_PANEL_SAFETY_ARGS,
      '--',
      path,
    ];
  }

  let res = await runGit(runner, root, args);
  if (
    res.ok &&
    res.exitCode !== 0 &&
    !untracked &&
    scope.mode === 'uncommitted' &&
    isUnbornHead(res.stderr)
  ) {
    res = await runGit(runner, root, [
      ...GLOBAL_SAFETY_ARGS,
      'diff',
      '--cached',
      '--no-color',
      '-M',
      '-U3',
      ...GIT_PANEL_SAFETY_ARGS,
      '--',
      path,
    ]);
  }
  if (!res.ok) return { state: 'error', code: res.code, message: res.message };
  if (res.stdout.trim() === '') return { state: 'empty' };
  if (/^(?:Binary files|GIT binary patch)/m.test(res.stdout)) return { state: 'binary' };
  const capped = capPatch(res.stdout, GIT_PANEL_MAX_PATCH_BYTES);
  return capped.state === 'over-cap'
    ? { state: 'over-cap', patch: capped.text, omittedBytes: capped.omittedBytes }
    : { state: 'ok', patch: capped.text };
}

export async function readGitPatchesUncached(
  root: string,
  scope: GitPanelScope,
  paths: readonly string[],
  runner: GitRunner = defaultGitRunner,
  fs: FileSystem = nodeFileSystem,
): Promise<GitPanelPatchesOutcome> {
  if (scope.mode === 'commit' && commitRevision(scope) === undefined) {
    return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
  }
  const targetPaths = paths.slice(0, GIT_PANEL_MAX_PATCH_PATHS);
  const [countsRaw, untracked] = await Promise.all([
    readNumstat(runner, root, scope),
    scope.mode === 'uncommitted'
      ? readUntrackedSet(runner, root, targetPaths)
      : Promise.resolve(new Set<string>()),
  ]);
  if (countsRaw === undefined) {
    return { state: 'error', code: 'git-failed', message: 'git numstat failed' };
  }
  const counts = parseNumstatZ(countsRaw);
  const outcomes: GitPanelPatchOutcome[] = new Array(targetPaths.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (nextIdx < targetPaths.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const target = targetPaths[idx];
      if (target !== undefined) {
        outcomes[idx] = await readSinglePatch(runner, root, scope, target, counts, untracked, fs);
      }
    }
  }

  const workers = Array.from({ length: Math.min(PATCH_READ_CONCURRENCY, targetPaths.length) }, () =>
    worker(),
  );
  await Promise.all(workers);

  const fragments: GitPanelPatchFragment[] = [];
  const patches: string[] = [];

  for (let i = 0; i < targetPaths.length; i += 1) {
    const path = targetPaths[i] as string;
    const outcome = outcomes[i] as GitPanelPatchOutcome;
    if (outcome.state === 'ok' || outcome.state === 'over-cap') patches.push(outcome.patch);
    fragments.push({
      path,
      state: outcome.state,
      ...(outcome.state === 'ok' || outcome.state === 'over-cap' ? { patch: outcome.patch } : {}),
      ...(outcome.state === 'vetoed' ? { reason: outcome.reason } : {}),
      ...(outcome.state === 'over-cap' ? { omittedBytes: outcome.omittedBytes } : {}),
      ...(outcome.state === 'error' ? { reason: outcome.message } : {}),
    });
  }

  return { state: 'ok', patches: patches.join('\n'), fragments };
}
