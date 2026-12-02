/**
 * Read-only git worktree discovery for `@dirijen/web`.
 *
 * Inspects a workspace's folders with `git worktree list --porcelain` so any
 * linked worktree belonging to the same repository is exposed cleanly as a
 * subworkspace and sessions started inside a worktree stay grouped under their
 * parent workspace.
 */

import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type {
  FsDirEntry,
  FsDirsResponse,
  FsFileEntry,
  FsFilesResponse,
  Subworkspace,
} from '../shared/api.ts';
import { defaultGitRunner, type GitRunner } from './git-runner.ts';
import { HttpError } from './http.ts';

const GIT_TIMEOUT_MS = 2500;

async function execGitStdout(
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

function folderLabel(dir: string): string {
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

export function inspectGitWorktreesMemoized(dir: string, memo: WorktreeMemo): Promise<DiscoveredWorktree[]> {
  const normalized = resolve(dir);
  const existing = memo.get(normalized);
  if (existing !== undefined) return existing;
  const pending = inspectGitWorktrees(normalized);
  memo.set(normalized, pending);
  return pending;
}

/**
 * Build the ordered list of subworkspaces for a workspace's explicit folders:
 * each explicit folder plus any discovered linked git worktrees of its repo.
 */
export async function resolveWorkspaceSubworkspaces(
  folders: readonly string[],
  memo: WorktreeMemo = new Map(),
): Promise<Subworkspace[]> {
  const normalizedFolders = folders.map((folder) => resolve(folder));
  const discoveredPerFolder = await Promise.all(
    normalizedFolders.map((folder) => inspectGitWorktreesMemoized(folder, memo)),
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
): Promise<DiscoveredWorktree> {
  const branch = opts.branch.trim();
  if (!branch) {
    throw new HttpError(400, 'INVALID_BODY', 'branch name cannot be empty');
  }

  const normalizedRepo = resolve(repoDir);
  const existing = await inspectGitWorktrees(normalizedRepo);
  const [mainEntry] = existing;
  if (!mainEntry) {
    throw new HttpError(400, 'INVALID_BODY', `'${repoDir}' is not inside a git repository`);
  }

  try {
    await execGitStdout(undefined, ['check-ref-format', '--branch', branch]);
  } catch {
    throw new HttpError(400, 'INVALID_BODY', `invalid git branch name: '${branch}'`);
  }

  const baseName = basename(mainEntry.repoRoot) || 'repo';
  const slug = sanitizeWorktreeSlug(branch);
  const parentDir = dirname(mainEntry.repoRoot);
  let targetPath = join(parentDir, `${baseName}--${slug}`);
  let suffix = 2;
  while (existsSync(targetPath)) {
    targetPath = join(parentDir, `${baseName}--${slug}-${suffix}`);
    suffix += 1;
  }

  const args = ['worktree', 'add', '-b', branch, targetPath];
  if (opts.baseBranch?.trim()) args.push(opts.baseBranch.trim());

  try {
    await execGitStdout(mainEntry.repoRoot, args, { timeoutMs: 10_000 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new HttpError(409, 'INVALID_STATE', `could not create git worktree '${branch}': ${detail}`);
  }

  const resolvedTarget = resolve(targetPath);
  const refreshed = await inspectGitWorktrees(resolvedTarget);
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
export async function removeGitWorktree(worktreeDir: string, force = false): Promise<string> {
  const target = resolve(worktreeDir);
  const entries = await inspectGitWorktrees(target);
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

  try {
    await execGitStdout(entry.repoRoot, args, { timeoutMs: 10_000 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new HttpError(
      409,
      'INVALID_STATE',
      `could not remove git worktree '${entry.name}': ${detail}`,
      force ? undefined : 'Commit or discard uncommitted changes first, or retry with force.',
    );
  }
  return entry.repoRoot;
}

/** List subdirectories at `rawPath` (defaulting to home/cwd) for the UI folder picker. */
export async function listDirectoryFolders(
  rawPath?: string,
  fallbackPath = process.cwd(),
): Promise<FsDirsResponse> {
  const home = resolve(homedir());
  const requested = rawPath?.trim();
  const target =
    !requested || requested === ''
      ? resolve(fallbackPath)
      : requested === '~'
        ? home
        : requested.startsWith('~/')
          ? resolve(join(home, requested.slice(2)))
          : resolve(requested);

  const info = await stat(target).catch(() => null);
  if (!info?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `not a directory: ${target}`);
  }

  const dirents = await readdir(target, { withFileTypes: true }).catch((error) => {
    throw new HttpError(400, 'INVALID_BODY', `cannot read directory '${target}': ${String(error)}`);
  });

  const dirs = dirents
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 200);

  const entries: FsDirEntry[] = await Promise.all(
    dirs.map(async (dir) => {
      const full = join(target, dir.name);
      const gitMeta = await stat(join(full, '.git')).catch(() => null);
      const isWorktree = gitMeta?.isFile() ?? false;
      const isGitRepo = (gitMeta?.isDirectory() ?? false) || isWorktree;
      return {
        name: dir.name,
        path: full,
        isGitRepo,
        isWorktree,
      };
    }),
  );

  const parentDir = dirname(target);
  return {
    path: target,
    parent: parentDir !== target ? parentDir : null,
    home,
    entries,
  };
}

const SKIP_WALK_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'target',
]);

const FILE_INDEX_TTL_MS = 5000;
const FILE_INDEX_CACHE = new Map<string, { at: number; files: string[] }>();

async function collectRootRelFiles(rootDir: string): Promise<string[]> {
  const now = Date.now();
  const cached = FILE_INDEX_CACHE.get(rootDir);
  if (cached && now - cached.at < FILE_INDEX_TTL_MS) {
    return cached.files;
  }

  let files: string[] | null = null;
  try {
    const stdout = await execGitStdout(
      rootDir,
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { maxBytes: 4 * 1024 * 1024 },
    );
    files = stdout
      .split('\0')
      .filter((entry) => entry !== '')
      .slice(0, 6000);
  } catch {
    files = null;
  }

  if (files === null) {
    const walked: string[] = [];
    const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: rootDir, rel: '', depth: 0 }];
    while (queue.length > 0 && walked.length < 3000) {
      const current = queue.shift();
      if (!current) break;
      const dirents = await readdir(current.abs, { withFileTypes: true }).catch(() => []);
      for (const entry of dirents) {
        if (entry.name === '.' || entry.name === '..') continue;
        if (entry.isDirectory()) {
          if (current.depth >= 7 || SKIP_WALK_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
          const nextRel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`;
          queue.push({ abs: join(current.abs, entry.name), rel: nextRel, depth: current.depth + 1 });
        } else if (entry.isFile()) {
          walked.push(current.rel === '' ? entry.name : `${current.rel}/${entry.name}`);
          if (walked.length >= 3000) break;
        }
      }
    }
    files = walked;
  }

  if (FILE_INDEX_CACHE.size >= 24) {
    const oldest = FILE_INDEX_CACHE.keys().next().value;
    if (oldest !== undefined) FILE_INDEX_CACHE.delete(oldest);
  }
  FILE_INDEX_CACHE.set(rootDir, { at: now, files });
  return files;
}

function isSubsequence(haystack: string, needle: string): boolean {
  let j = 0;
  for (let i = 0; i < haystack.length && j < needle.length; i += 1) {
    if (haystack[i] === needle[j]) j += 1;
  }
  return j === needle.length;
}

function scoreFileMatch(relPath: string, name: string, qLower: string): number {
  if (qLower === '') return 0;
  const nameLower = name.toLowerCase();
  const pathLower = relPath.toLowerCase();
  if (nameLower === qLower) return 1;
  if (nameLower.startsWith(qLower)) return 2;
  if (pathLower.includes(`/${qLower}`)) return 3;
  if (nameLower.includes(qLower)) return 4;
  if (pathLower.includes(qLower)) return 5;
  if (isSubsequence(pathLower, qLower)) return 6;
  return -1;
}

/**
 * List & fuzzy-search files under `cwd` (plus any secondary workspace folders)
 * for `@` file-mention autocomplete.
 */
export async function listWorkspaceFiles(input: {
  cwd: string;
  extraRoots?: readonly string[];
  query?: string;
  limit?: number;
}): Promise<FsFilesResponse> {
  const primaryRoot = resolve(input.cwd);
  const primaryStat = await stat(primaryRoot).catch(() => null);
  if (!primaryStat?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `not a directory: ${primaryRoot}`);
  }

  const limit = Math.min(50, Math.max(1, input.limit ?? 15));
  const rawQuery = input.query?.trim() ?? '';
  const qLower = rawQuery.replace(/^@+/, '').toLowerCase();

  const seenRoots = new Set<string>([primaryRoot]);
  const roots: Array<{ dir: string; primary: boolean; label?: string }> = [
    { dir: primaryRoot, primary: true },
  ];
  for (const extra of input.extraRoots ?? []) {
    const resolvedExtra = resolve(extra);
    if (seenRoots.has(resolvedExtra)) continue;
    const extraStat = await stat(resolvedExtra).catch(() => null);
    if (!extraStat?.isDirectory()) continue;
    seenRoots.add(resolvedExtra);
    roots.push({ dir: resolvedExtra, primary: false, label: folderLabel(resolvedExtra) });
    if (roots.length >= 6) break;
  }

  const rootLists = await Promise.all(
    roots.map(async (root) => ({
      root,
      relFiles: await collectRootRelFiles(root.dir),
    })),
  );

  const ranked: Array<{ entry: FsFileEntry; score: number; primaryRank: number; depth: number }> = [];
  for (const { root, relFiles } of rootLists) {
    for (const rel of relFiles) {
      const name = basename(rel) || rel;
      const searchTarget = root.label ? `${root.label}/${rel}` : rel;
      const score = scoreFileMatch(searchTarget, name, qLower);
      if (score < 0) continue;
      const fullPath = join(root.dir, rel);
      const depth = rel.split('/').length;
      ranked.push({
        entry: {
          name,
          relPath: rel,
          mentionPath: root.primary ? rel : fullPath,
          fullPath,
          ...(root.label ? { rootLabel: root.label } : {}),
        },
        score,
        primaryRank: root.primary ? 0 : 1,
        depth,
      });
    }
  }

  ranked.sort(
    (a, b) =>
      a.score - b.score ||
      a.primaryRank - b.primaryRank ||
      a.depth - b.depth ||
      a.entry.relPath.length - b.entry.relPath.length ||
      a.entry.relPath.localeCompare(b.entry.relPath),
  );

  return {
    root: primaryRoot,
    query: rawQuery,
    files: ranked.slice(0, limit).map((item) => item.entry),
    truncated: ranked.length > limit,
  };
}
