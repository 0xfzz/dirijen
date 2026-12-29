/**
 * Read-only git history/status queries for the web Changes panel.
 */

import type { GitPanelHistoryOutcome, GitPanelScope, GitPanelStatusOutcome } from '@dirijen/web-sdk';
import {
  commitRevision,
  GIT_PANEL_MAX_FILES,
  GIT_PANEL_SAFETY_ARGS,
  GLOBAL_SAFETY_ARGS,
  isNotGitRepo,
  isUnbornHead,
  revisionArgs,
  runGit,
} from './git-panel-exec.ts';
import {
  HISTORY_LIMIT,
  parseHistoryZ,
  parseNameStatusZ,
  parseNumstatZ,
  parsePorcelainV2,
  withCounts,
} from './git-panel-parsers.ts';
import { defaultGitRunner, type GitRunner } from './git-runner.ts';

export async function readNumstat(
  runner: GitRunner,
  root: string,
  scope: GitPanelScope,
): Promise<string | undefined> {
  if (scope.mode === 'commit') {
    const commit = commitRevision(scope);
    if (commit === undefined) return undefined;
    const res = await runGit(runner, root, [
      ...GLOBAL_SAFETY_ARGS,
      'show',
      '--format=',
      '--numstat',
      '-z',
      '-M',
      ...GIT_PANEL_SAFETY_ARGS,
      ...revisionArgs(commit),
    ]);
    return res.ok && res.exitCode === 0 ? res.stdout : undefined;
  }
  const res = await runGit(runner, root, [
    ...GLOBAL_SAFETY_ARGS,
    'diff',
    '--numstat',
    '-z',
    '-M',
    'HEAD',
    ...GIT_PANEL_SAFETY_ARGS,
  ]);
  if (res.ok && res.exitCode === 0) return res.stdout;
  if (res.ok && isUnbornHead(res.stderr)) {
    const cached = await runGit(runner, root, [
      ...GLOBAL_SAFETY_ARGS,
      'diff',
      '--numstat',
      '-z',
      '--cached',
      ...GIT_PANEL_SAFETY_ARGS,
    ]);
    return cached.ok ? cached.stdout : '';
  }
  return undefined;
}

export async function readGitHistoryUncached(
  root: string,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelHistoryOutcome> {
  const res = await runGit(
    runner,
    root,
    [
      ...GLOBAL_SAFETY_ARGS,
      'log',
      '-z',
      '--format=%H%x00%h%x00%aI%x00%an%x00%s',
      '-n',
      String(HISTORY_LIMIT),
    ],
    256 * 1024,
  );
  if (!res.ok) return { state: 'error', code: res.code, message: res.message };
  if (res.exitCode !== 0) {
    if (isUnbornHead(res.stderr)) return { state: 'ok', commits: [] };
    if (isNotGitRepo(res.stderr)) {
      return { state: 'error', code: 'not_git_repo', message: 'This folder is not a git repository.' };
    }
    return {
      state: 'error',
      code: 'git-failed',
      message: res.stderr.trim() || 'git log failed',
    };
  }
  return { state: 'ok', commits: parseHistoryZ(res.stdout) };
}

export async function readGitStatusUncached(
  root: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelStatusOutcome> {
  if (scope.mode === 'commit') {
    const commit = commitRevision(scope);
    if (commit === undefined) {
      return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
    }
    const [counts, names] = await Promise.all([
      readNumstat(runner, root, scope),
      runGit(runner, root, [
        ...GLOBAL_SAFETY_ARGS,
        'show',
        '--format=',
        '--name-status',
        '-z',
        '-M',
        ...GIT_PANEL_SAFETY_ARGS,
        ...revisionArgs(commit),
      ]),
    ]);
    if (counts === undefined) {
      return { state: 'error', code: 'git-failed', message: 'git show numstat failed' };
    }
    if (!names.ok || names.exitCode !== 0) {
      return {
        state: 'error',
        code: names.ok ? 'git-failed' : names.code,
        message: names.ok ? names.stderr.trim() || 'git show failed' : names.message,
      };
    }
    const countMap = parseNumstatZ(counts);
    const all = parseNameStatusZ(names.stdout).map((entry) => withCounts(entry, countMap));
    return {
      state: 'ok',
      files: all.slice(0, GIT_PANEL_MAX_FILES),
      omittedFiles: Math.max(0, all.length - GIT_PANEL_MAX_FILES),
    };
  }

  const [porcelain, counts] = await Promise.all([
    runGit(runner, root, [...GLOBAL_SAFETY_ARGS, 'status', '--porcelain=v2', '-z']),
    readNumstat(runner, root, scope),
  ]);
  if (!porcelain.ok) {
    return { state: 'error', code: porcelain.code, message: porcelain.message };
  }
  if (porcelain.exitCode !== 0) {
    if (isNotGitRepo(porcelain.stderr)) {
      return { state: 'error', code: 'not_git_repo', message: 'This folder is not a git repository.' };
    }
    return {
      state: 'error',
      code: 'git-failed',
      message: porcelain.stderr.trim() || 'git status failed',
    };
  }
  const countMap = parseNumstatZ(counts ?? '');
  const all = parsePorcelainV2(porcelain.stdout)
    .filter((entry) => entry.staged || entry.worktree || entry.untracked)
    .map((entry) => withCounts(entry, countMap));
  return {
    state: 'ok',
    files: all.slice(0, GIT_PANEL_MAX_FILES),
    omittedFiles: Math.max(0, all.length - GIT_PANEL_MAX_FILES),
  };
}
