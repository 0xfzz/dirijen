/**
 * Read-only git adapter for the web Changes panel.
 * Runs git with hardened argv (`shell: false`, `GIT_OPTIONAL_LOCKS=0`,
 * `-c core.fsmonitor=false`, `--no-ext-diff`, `--no-textconv`), enforces
 * repo-root containment via realpath, and caps output sizes.
 */

import { relative, resolve } from 'node:path';
import { nodeFileSystem } from '@dirijen/platform/fs';
import {
  type GitPanelBlobOutcome,
  type GitPanelCommit,
  type GitPanelFileRow,
  type GitPanelHistoryOutcome,
  type GitPanelPatchesOutcome,
  type GitPanelPatchFragment,
  type GitPanelPatchOutcome,
  type GitPanelScope,
  type GitPanelSide,
  type GitPanelStatusOutcome,
  isCommitSha,
  isRepoPath,
  type SessionGitContext,
} from '@dirijen/web-sdk';
import { TtlCoalescingCache } from '../caches.ts';
import { isPathInside, readBoundedFile } from '../files/fs-safety.ts';
import { defaultGitRunner, type GitExecResult, type GitRunner } from './git-runner.ts';

const GLOBAL_SAFETY_ARGS: readonly string[] = ['-c', 'core.fsmonitor=false'];
const GIT_PANEL_SAFETY_ARGS: readonly string[] = ['--no-ext-diff', '--no-textconv'];

export const GIT_PANEL_MAX_FILES = 300;
export const GIT_PANEL_MAX_PATCH_BYTES = 512 * 1024;
export const GIT_PANEL_MAX_BLOB_BYTES = 1024 * 1024;
export const GIT_PANEL_MAX_PATCH_PATHS = 40;
const GIT_TIMEOUT_MS = 4_000;
const HISTORY_LIMIT = 40;

const utf8Decoder = new TextDecoder('utf-8');

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function runGit(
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

async function resolveContained(root: string, path: string): Promise<string | undefined> {
  if (!isRepoPath(path)) return undefined;
  const base = await nodeFileSystem.realpath(root).catch(() => undefined);
  if (base === undefined) return undefined;
  const candidate = resolve(root, path);
  const real = await nodeFileSystem.realpath(candidate).catch(() => candidate);
  if (!isPathInside(base, real)) return undefined;
  return candidate;
}

function isNotGitRepo(stderr: string): boolean {
  return /not a git repository/i.test(stderr);
}

function isUnbornHead(stderr: string): boolean {
  return /does not have any commits yet|ambiguous argument 'HEAD'|bad revision 'HEAD'|unknown revision/i.test(
    stderr,
  );
}

// --- Pure parsers ------------------------------------------------------------

export function parseHistoryZ(output: string): GitPanelCommit[] {
  const fields = output.split('\0');
  const commits: GitPanelCommit[] = [];
  for (let index = 0; index + 4 < fields.length; index += 5) {
    const sha = fields[index] ?? '';
    const shortSha = fields[index + 1] ?? '';
    const date = fields[index + 2] ?? '';
    const author = fields[index + 3] ?? '';
    const subject = fields[index + 4] ?? '';
    if (!isCommitSha(sha) || !isCommitSha(shortSha) || subject === '') continue;
    commits.push({ sha, shortSha, date, author, subject });
  }
  return commits.slice(0, HISTORY_LIMIT);
}

interface PorcelainEntry {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: string;
  readonly staged: boolean;
  readonly worktree: boolean;
  readonly untracked: boolean;
}

function statusCode(xy: string): string {
  if (xy.includes('R')) return 'R';
  if (xy.includes('C')) return 'C';
  if (xy.includes('D')) return 'D';
  if (xy.includes('A')) return 'A';
  if (xy.includes('U')) return 'U';
  return 'M';
}

export function parsePorcelainV2(output: string): PorcelainEntry[] {
  const parts = output.split('\0');
  const entries: PorcelainEntry[] = [];
  let index = 0;
  while (index < parts.length) {
    const head = parts[index];
    if (head === undefined || head === '') {
      index += 1;
      continue;
    }
    if (head.startsWith('? ')) {
      const path = head.slice(2);
      if (isRepoPath(path)) {
        entries.push({ path, status: 'A', staged: false, worktree: true, untracked: true });
      }
      index += 1;
      continue;
    }
    const kind = head[0];
    if ((kind !== '1' && kind !== '2') || head.length < 4) {
      index += 1;
      continue;
    }
    const xy = head.slice(2, 4);
    const fields = head.split(' ');
    const path = fields.slice(kind === '2' ? 9 : 8).join(' ');
    if (!isRepoPath(path)) {
      index += 1;
      continue;
    }
    const oldPath = kind === '2' ? parts[index + 1] : undefined;
    entries.push({
      path,
      ...(oldPath !== undefined && isRepoPath(oldPath) ? { oldPath } : {}),
      status: statusCode(xy),
      staged: xy[0] !== '.' && xy[0] !== undefined,
      worktree: xy[1] !== '.' && xy[1] !== undefined,
      untracked: false,
    });
    index += kind === '2' && oldPath !== undefined ? 2 : 1;
  }
  return entries;
}

interface Numstat {
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

export function parseNumstatZ(output: string): Map<string, Numstat> {
  const counts = new Map<string, Numstat>();
  let pending: { added: string; deleted: string; paths: string[] } | undefined;
  const finish = (): void => {
    if (pending === undefined) return;
    const { added, deleted, paths } = pending;
    const binary = added.trim() === '-' || deleted.trim() === '-';
    const stat: Numstat = {
      additions: binary ? 0 : Number.parseInt(added, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(deleted, 10) || 0,
      binary,
    };
    for (const path of paths) {
      if (isRepoPath(path)) counts.set(path, stat);
    }
    pending = undefined;
  };

  for (const part of output.split('\0')) {
    if (part === '') {
      finish();
      continue;
    }
    if (part.includes('\t')) {
      finish();
      const fields = part.split('\t');
      const path = fields.slice(2).join('\t');
      pending = {
        added: fields[0] ?? '',
        deleted: fields[1] ?? '',
        paths: path === '' ? [] : [path],
      };
    } else if (pending !== undefined) {
      pending.paths.push(part);
    }
  }
  finish();
  return counts;
}

interface NameStatusEntry {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: string;
}

export function parseNameStatusZ(output: string): NameStatusEntry[] {
  const parts = output.split('\0');
  const entries: NameStatusEntry[] = [];
  let index = 0;
  while (index < parts.length) {
    const token = parts[index] ?? '';
    if (token === '') {
      index += 1;
      continue;
    }
    if (!/^[A-Z][0-9]*$/.test(token)) {
      index += 1;
      continue;
    }
    const status = token[0] ?? 'M';
    if (status === 'R' || status === 'C') {
      const oldPath = parts[index + 1];
      const path = parts[index + 2];
      if (path !== undefined && isRepoPath(path)) {
        entries.push({
          path,
          ...(oldPath !== undefined && isRepoPath(oldPath) ? { oldPath } : {}),
          status,
        });
      }
      index += 3;
      continue;
    }
    const path = parts[index + 1];
    if (path !== undefined && isRepoPath(path)) entries.push({ path, status });
    index += 2;
  }
  return entries;
}

function withCounts(entry: PorcelainEntry | NameStatusEntry, counts: Map<string, Numstat>): GitPanelFileRow {
  const count = counts.get(entry.path);
  return {
    path: entry.path,
    ...('oldPath' in entry && entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
    status: entry.status,
    additions: count?.additions ?? 0,
    deletions: count?.deletions ?? 0,
    binary: count?.binary ?? false,
    untracked: 'untracked' in entry ? entry.untracked : false,
  };
}

function capPatch(
  text: string,
  maxBytes: number,
): { state: 'ok' | 'over-cap'; text: string; omittedBytes: number } {
  const bytes = utf8ByteLength(text);
  if (bytes <= maxBytes) return { state: 'ok', text, omittedBytes: 0 };
  let lo = 0;
  let hi = Math.min(text.length, maxBytes);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const kept = text.slice(0, lo);
  return {
    state: 'over-cap',
    text: kept,
    omittedBytes: bytes - utf8ByteLength(kept),
  };
}

// --- Reader operations -------------------------------------------------------

async function readNumstat(
  runner: GitRunner,
  root: string,
  scope: GitPanelScope,
): Promise<string | undefined> {
  if (scope.mode === 'commit') {
    if (!scope.commit) return undefined;
    const res = await runGit(runner, root, [
      ...GLOBAL_SAFETY_ARGS,
      'show',
      '--format=',
      '--numstat',
      '-z',
      '-M',
      ...GIT_PANEL_SAFETY_ARGS,
      scope.commit,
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

async function readGitHistoryUncached(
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

async function readGitStatusUncached(
  root: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelStatusOutcome> {
  if (scope.mode === 'commit') {
    if (!scope.commit || !isCommitSha(scope.commit)) {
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
        scope.commit,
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
): Promise<GitPanelPatchOutcome> {
  if (scope.mode === 'commit' && (!scope.commit || !isCommitSha(scope.commit))) {
    return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
  }
  const contained = await resolveContained(root, path);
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
  } else if (scope.mode === 'commit') {
    args = [
      ...GLOBAL_SAFETY_ARGS,
      'show',
      '--format=',
      '--no-color',
      '-M',
      '-U3',
      scope.commit as string,
      ...GIT_PANEL_SAFETY_ARGS,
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

async function readGitPatchesUncached(
  root: string,
  scope: GitPanelScope,
  paths: readonly string[],
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelPatchesOutcome> {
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
        outcomes[idx] = await readSinglePatch(runner, root, scope, target, counts, untracked);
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

async function readGitBlobUncached(
  root: string,
  side: GitPanelSide,
  path: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelBlobOutcome> {
  if (scope.mode === 'commit' && (!scope.commit || !isCommitSha(scope.commit))) {
    return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
  }
  const contained = await resolveContained(root, path);
  if (contained === undefined) {
    return { state: 'error', code: 'unsafe-path', message: 'path is outside the session root' };
  }

  if (side === 'new' && scope.mode === 'uncommitted') {
    const read = await readBoundedFile(contained, GIT_PANEL_MAX_BLOB_BYTES, { probeOverflow: true });
    if (!read.ok) {
      return read.code === 'symlink'
        ? { state: 'error', code: 'unsafe-path', message: read.message }
        : { state: 'error', code: 'unreadable', message: 'blob could not be read' };
    }
    return {
      state: 'ok',
      text: utf8Decoder.decode(read.buffer.subarray(0, GIT_PANEL_MAX_BLOB_BYTES)),
      truncated: read.size > GIT_PANEL_MAX_BLOB_BYTES,
    };
  }

  let rev: string;
  if (scope.mode === 'commit') {
    rev = side === 'old' ? `${scope.commit}^` : (scope.commit as string);
  } else {
    rev = side === 'old' ? 'HEAD' : ':';
  }

  const res = await runGit(
    runner,
    root,
    [...GLOBAL_SAFETY_ARGS, 'show', ...GIT_PANEL_SAFETY_ARGS, `${rev}:${path}`],
    GIT_PANEL_MAX_BLOB_BYTES,
  );
  if (!res.ok) return { state: 'error', code: res.code, message: res.message };
  if (res.exitCode !== 0) {
    if (side === 'old') return { state: 'ok', text: '', truncated: false };
    return { state: 'error', code: 'git-failed', message: res.stderr.trim() || 'blob could not be read' };
  }
  const capped = capPatch(res.stdout, GIT_PANEL_MAX_BLOB_BYTES);
  return {
    state: 'ok',
    text: capped.text,
    truncated: capped.state === 'over-cap',
  };
}

export interface ParsedBranchHeaders {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly unborn: boolean;
  readonly headShortSha?: string | undefined;
  readonly upstream?: string | undefined;
  readonly ahead?: number | undefined;
  readonly behind?: number | undefined;
}

export function parsePorcelainBranchHeadersZ(output: string): ParsedBranchHeaders {
  let branch: string | null = null;
  let detached = false;
  let unborn = false;
  let headShortSha: string | undefined;
  let upstream: string | undefined;
  let ahead: number | undefined;
  let behind: number | undefined;

  for (const record of output.split('\0')) {
    if (!record.startsWith('# ')) continue;
    if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length).trim();
      if (oid === '(initial)') {
        unborn = true;
      } else if (isCommitSha(oid)) {
        headShortSha = oid.slice(0, 7);
      }
    } else if (record.startsWith('# branch.head ')) {
      const head = record.slice('# branch.head '.length).trim();
      if (head === '(detached)') {
        detached = true;
        branch = null;
      } else if (head !== '') {
        branch = head;
      }
    } else if (record.startsWith('# branch.upstream ')) {
      const up = record.slice('# branch.upstream '.length).trim();
      if (up !== '') upstream = up;
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^\+(\d+)\s+-(\d+)$/.exec(record.slice('# branch.ab '.length).trim());
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    }
  }

  return {
    branch,
    detached,
    unborn,
    ...(headShortSha !== undefined ? { headShortSha } : {}),
    ...(upstream !== undefined ? { upstream } : {}),
    ...(ahead !== undefined ? { ahead } : {}),
    ...(behind !== undefined ? { behind } : {}),
  };
}

async function readGitContextUncached(
  cwd: string,
  runner: GitRunner = defaultGitRunner,
): Promise<SessionGitContext> {
  const normalizedCwd = resolve(cwd);
  const realCwd = await nodeFileSystem.realpath(normalizedCwd).catch(() => normalizedCwd);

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
      const resolvedTop = await nodeFileSystem
        .realpath(resolve(normalizedCwd, rawTop))
        .catch(() => resolve(normalizedCwd, rawTop));
      repoRoot = resolvedTop;
      const rel = relative(resolvedTop, realCwd).replace(/\\/g, '/');
      if (rel !== '' && !rel.startsWith('..')) {
        relativeSubdir = rel;
      }
    }
    if (rawGitDir !== undefined && rawCommonDir !== undefined) {
      const absGitDir = await nodeFileSystem
        .realpath(resolve(normalizedCwd, rawGitDir))
        .catch(() => resolve(normalizedCwd, rawGitDir));
      const absCommonDir = await nodeFileSystem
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

// --- Result cache: 1s TTL + in-flight coalescing at the export surface -------
//
// Concurrent panes asking for the same root+operation share one git spawn.
// There is no file-write seam in this module to invalidate on, so freshness
// is TTL-only (1s): a write landing inside the window is picked up by the
// next call after expiry. Only `state: 'ok'` outcomes are cached (transient
// git failures must retry immediately); `SessionGitContext` has no state
// discriminant and is always cacheable. Caches are keyed per runner so test
// fakes never observe the production runner's entries.
const GIT_PANEL_CACHE_TTL_MS = 1_000;

const gitCachesByRunner = new WeakMap<object, TtlCoalescingCache<unknown>>();
const liveGitCaches = new Set<TtlCoalescingCache<unknown>>();

function gitCacheFor(runner: GitRunner): TtlCoalescingCache<unknown> {
  let cache = gitCachesByRunner.get(runner);
  if (cache === undefined) {
    cache = new TtlCoalescingCache<unknown>({ ttlMs: GIT_PANEL_CACHE_TTL_MS, maxEntries: 256 });
    gitCachesByRunner.set(runner, cache);
    liveGitCaches.add(cache);
  }
  return cache;
}

/** Drop every cached git-panel outcome (tests, and any future write seam). */
export function clearGitPanelCache(): void {
  for (const cache of liveGitCaches) cache.clear();
}

function isCacheableGitOutcome(value: unknown): boolean {
  if (value !== null && typeof value === 'object' && 'state' in value) {
    return (value as { readonly state: unknown }).state === 'ok';
  }
  return true;
}

function gitScopeKey(scope: GitPanelScope): string {
  return scope.mode === 'commit' ? `commit:${scope.commit ?? ''}` : 'uncommitted';
}

export async function readGitHistory(
  root: string,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelHistoryOutcome> {
  return gitCacheFor(runner).getOrLoad(`history\0${root}`, () => readGitHistoryUncached(root, runner), {
    cacheResult: isCacheableGitOutcome,
  }) as Promise<GitPanelHistoryOutcome>;
}

export async function readGitStatus(
  root: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelStatusOutcome> {
  return gitCacheFor(runner).getOrLoad(
    `status\0${root}\0${gitScopeKey(scope)}`,
    () => readGitStatusUncached(root, scope, runner),
    { cacheResult: isCacheableGitOutcome },
  ) as Promise<GitPanelStatusOutcome>;
}

export async function readGitPatches(
  root: string,
  scope: GitPanelScope,
  paths: readonly string[],
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelPatchesOutcome> {
  const effectivePaths = paths.slice(0, GIT_PANEL_MAX_PATCH_PATHS);
  return gitCacheFor(runner).getOrLoad(
    `patch\0${root}\0${gitScopeKey(scope)}\0${effectivePaths.join('\0')}`,
    () => readGitPatchesUncached(root, scope, paths, runner),
    { cacheResult: isCacheableGitOutcome },
  ) as Promise<GitPanelPatchesOutcome>;
}

export async function readGitBlob(
  root: string,
  side: GitPanelSide,
  path: string,
  scope: GitPanelScope,
  runner: GitRunner = defaultGitRunner,
): Promise<GitPanelBlobOutcome> {
  return gitCacheFor(runner).getOrLoad(
    `blob\0${root}\0${side}\0${gitScopeKey(scope)}\0${path}`,
    () => readGitBlobUncached(root, side, path, scope, runner),
    { cacheResult: isCacheableGitOutcome },
  ) as Promise<GitPanelBlobOutcome>;
}

export async function readGitContext(
  cwd: string,
  runner: GitRunner = defaultGitRunner,
): Promise<SessionGitContext> {
  return gitCacheFor(runner).getOrLoad(
    `context\0${resolve(cwd)}`,
    () => readGitContextUncached(cwd, runner),
    { cacheResult: isCacheableGitOutcome },
  ) as Promise<SessionGitContext>;
}
