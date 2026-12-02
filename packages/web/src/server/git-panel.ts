/**
 * Read-only git adapter for the web Changes panel.
 * Runs git with hardened argv (`shell: false`, `GIT_OPTIONAL_LOCKS=0`,
 * `-c core.fsmonitor=false`, `--no-ext-diff`, `--no-textconv`), enforces
 * repo-root containment via realpath, and caps output sizes.
 */

import { spawn } from 'node:child_process';
import { open, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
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
} from '../shared/git-types.ts';

const GLOBAL_SAFETY_ARGS: readonly string[] = ['-c', 'core.fsmonitor=false'];
const GIT_PANEL_SAFETY_ARGS: readonly string[] = ['--no-ext-diff', '--no-textconv'];

export const GIT_PANEL_MAX_FILES = 300;
export const GIT_PANEL_MAX_PATCH_BYTES = 512 * 1024;
export const GIT_PANEL_MAX_BLOB_BYTES = 1024 * 1024;
export const GIT_PANEL_MAX_PATCH_PATHS = 40;
const GIT_TIMEOUT_MS = 4_000;
const HISTORY_LIMIT = 40;

type GitRunResult =
  | { readonly ok: true; readonly stdout: string; readonly stderr: string; readonly exitCode: number }
  | {
      readonly ok: false;
      readonly code: 'timeout' | 'cap' | 'spawn-error';
      readonly message: string;
    };

function runGit(
  cwd: string,
  args: readonly string[],
  maxBytes = GIT_PANEL_MAX_PATCH_BYTES,
): Promise<GitRunResult> {
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn('git', args, {
      cwd,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return Promise.resolve({ ok: false, code: 'spawn-error', message: 'git could not be started' });
  }

  return new Promise<GitRunResult>((resolvePromise) => {
    let stdout = '';
    let stderr = '';
    let overCap = false;
    let settled = false;

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      settle({ ok: false, code: 'timeout', message: 'git timed out' });
    }, GIT_TIMEOUT_MS);

    function settle(result: GitRunResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    }

    const collect =
      (stream: 'stdout' | 'stderr') =>
      (chunk: Buffer | string): void => {
        const text = chunk.toString();
        if (stream === 'stdout') stdout += text;
        else stderr += text;
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > maxBytes) {
          overCap = true;
          child.kill('SIGTERM');
          settle({ ok: false, code: 'cap', message: 'git output exceeded the cap' });
        }
      };

    child.stdout?.on('data', collect('stdout'));
    child.stderr?.on('data', collect('stderr'));
    child.on('error', () => settle({ ok: false, code: 'spawn-error', message: 'git failed to start' }));
    child.on('close', (code) => {
      if (overCap) {
        settle({ ok: false, code: 'cap', message: 'git output exceeded the cap' });
        return;
      }
      settle({ ok: true, stdout, stderr, exitCode: code ?? 1 });
    });
  });
}

async function resolveContained(root: string, path: string): Promise<string | undefined> {
  if (!isRepoPath(path)) return undefined;
  const base = await realpath(root).catch(() => undefined);
  if (base === undefined) return undefined;
  const candidate = resolve(root, path);
  const real = await realpath(candidate).catch(() => candidate);
  if (real !== base && !real.startsWith(`${base}${sep}`)) return undefined;
  return candidate;
}

async function boundedRead(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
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
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return { state: 'ok', text, omittedBytes: 0 };
  let end = text.length;
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) end -= 1;
  const kept = text.slice(0, end);
  return {
    state: 'over-cap',
    text: kept,
    omittedBytes: bytes - Buffer.byteLength(kept, 'utf8'),
  };
}

// --- Reader operations -------------------------------------------------------

async function readNumstat(root: string, scope: GitPanelScope): Promise<string | undefined> {
  if (scope.mode === 'commit') {
    if (!scope.commit) return undefined;
    const res = await runGit(root, [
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
  const res = await runGit(root, [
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
    const cached = await runGit(root, [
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

export async function readGitHistory(root: string): Promise<GitPanelHistoryOutcome> {
  const res = await runGit(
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

export async function readGitStatus(root: string, scope: GitPanelScope): Promise<GitPanelStatusOutcome> {
  if (scope.mode === 'commit') {
    if (!scope.commit || !isCommitSha(scope.commit)) {
      return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
    }
    const [counts, names] = await Promise.all([
      readNumstat(root, scope),
      runGit(root, [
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
    runGit(root, [...GLOBAL_SAFETY_ARGS, 'status', '--porcelain=v2', '-z']),
    readNumstat(root, scope),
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

async function readUntrackedSet(root: string, paths: readonly string[]): Promise<Set<string>> {
  const safePaths = paths.filter((p) => isRepoPath(p));
  if (safePaths.length === 0) return new Set();
  const res = await runGit(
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
      : (await readUntrackedSet(root, [path])).has(path));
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

  let res = await runGit(root, args);
  if (
    res.ok &&
    res.exitCode !== 0 &&
    !untracked &&
    scope.mode === 'uncommitted' &&
    isUnbornHead(res.stderr)
  ) {
    res = await runGit(root, [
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

export async function readGitPatches(
  root: string,
  scope: GitPanelScope,
  paths: readonly string[],
): Promise<GitPanelPatchesOutcome> {
  const targetPaths = paths.slice(0, GIT_PANEL_MAX_PATCH_PATHS);
  const [countsRaw, untracked] = await Promise.all([
    readNumstat(root, scope),
    scope.mode === 'uncommitted' ? readUntrackedSet(root, targetPaths) : Promise.resolve(new Set<string>()),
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
        outcomes[idx] = await readSinglePatch(root, scope, target, counts, untracked);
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

export async function readGitBlob(
  root: string,
  side: GitPanelSide,
  path: string,
  scope: GitPanelScope,
): Promise<GitPanelBlobOutcome> {
  if (scope.mode === 'commit' && (!scope.commit || !isCommitSha(scope.commit))) {
    return { state: 'error', code: 'invalid_commit', message: 'a valid commit is required' };
  }
  const contained = await resolveContained(root, path);
  if (contained === undefined) {
    return { state: 'error', code: 'unsafe-path', message: 'path is outside the session root' };
  }

  if (side === 'new' && scope.mode === 'uncommitted') {
    try {
      const buffer = await boundedRead(contained, GIT_PANEL_MAX_BLOB_BYTES);
      return {
        state: 'ok',
        text: buffer.subarray(0, GIT_PANEL_MAX_BLOB_BYTES).toString('utf8'),
        truncated: buffer.byteLength > GIT_PANEL_MAX_BLOB_BYTES,
      };
    } catch {
      return { state: 'error', code: 'unreadable', message: 'blob could not be read' };
    }
  }

  let rev: string;
  if (scope.mode === 'commit') {
    rev = side === 'old' ? `${scope.commit}^` : (scope.commit as string);
  } else {
    rev = side === 'old' ? 'HEAD' : ':';
  }

  const res = await runGit(
    root,
    [...GLOBAL_SAFETY_ARGS, 'show', ...GIT_PANEL_SAFETY_ARGS, `${rev}:${path}`],
    GIT_PANEL_MAX_BLOB_BYTES,
  );
  if (!res.ok) return { state: 'error', code: res.code, message: res.message };
  if (res.exitCode !== 0) {
    if (side === 'old') return { state: 'ok', text: '', truncated: false };
    return { state: 'error', code: 'git-failed', message: res.stderr.trim() || 'blob could not be read' };
  }
  return {
    state: 'ok',
    text: res.stdout.slice(0, GIT_PANEL_MAX_BLOB_BYTES),
    truncated: Buffer.byteLength(res.stdout) > GIT_PANEL_MAX_BLOB_BYTES,
  };
}
