/**
 * Filesystem browsing for `@dirijen/web`: folder pickers, folder creation, and
 * file-mention search. Kept separate from git worktree discovery so git code
 * stays about git and FS code stays about the filesystem.
 */

import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { mkdir, readdir, stat } from '@dirijen/platform/fs';
import type { FsDirEntry, FsDirsResponse, FsFileEntry, FsFilesResponse } from '@dirijen/web-sdk';
import { execGitStdout, folderLabel } from '../git/git-worktree.ts';
import { HttpError } from '../http.ts';

/** Resolve a user-supplied browse path (`~`, `~/…`, relative, absolute) to an absolute path. */
function resolveBrowsePath(rawPath: string | undefined, fallbackPath: string): string {
  const home = resolve(homedir());
  const requested = rawPath?.trim();
  if (!requested || requested === '') return resolve(fallbackPath);
  if (requested === '~') return home;
  if (requested.startsWith('~/')) return resolve(join(home, requested.slice(2)));
  return resolve(requested);
}

/** List subdirectories at `rawPath` (defaulting to home/cwd) for the UI folder picker. */
export async function listDirectoryFolders(
  rawPath?: string,
  fallbackPath = process.cwd(),
): Promise<FsDirsResponse> {
  const home = resolve(homedir());
  const target = resolveBrowsePath(rawPath, fallbackPath);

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

/**
 * Create a folder named `rawName` inside `parentRaw` and return its listing, so the
 * folder picker can jump straight into the directory it just made.
 */
export async function createDirectory(
  parentRaw: string | undefined,
  rawName: string,
  fallbackPath = process.cwd(),
): Promise<FsDirsResponse> {
  const parent = resolveBrowsePath(parentRaw, fallbackPath);
  const name = rawName.trim();

  if (
    name === '' ||
    name === '.' ||
    name === '..' ||
    name.startsWith('.') ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0')
  ) {
    throw new HttpError(400, 'INVALID_BODY', 'folder name must be a single visible path segment');
  }

  const info = await stat(parent).catch(() => null);
  if (!info?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `not a directory: ${parent}`);
  }

  const target = join(parent, name);
  try {
    await mkdir(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      throw new HttpError(409, 'INVALID_STATE', `'${name}' already exists in ${parent}`);
    }
    throw new HttpError(400, 'INVALID_BODY', `cannot create folder '${name}': ${String(error)}`);
  }

  return listDirectoryFolders(target);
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
const FILE_INDEX_MAX_ROOTS = 24;

interface RootFileIndex {
  readonly files: string[];
  readonly dirs: string[];
}

interface FileIndexEntry extends RootFileIndex {
  readonly at: number;
  /** Root directory `mtimeMs` captured before the load; a change forces a refresh. */
  readonly mtimeSig: number | null;
}

const FILE_INDEX_CACHE = new Map<string, FileIndexEntry>();
const FILE_INDEX_INFLIGHT = new Map<string, Promise<RootFileIndex>>();

async function rootMtimeSig(rootDir: string): Promise<number | null> {
  const info = await stat(rootDir).catch(() => null);
  return info?.mtimeMs ?? null;
}

function storeFileIndexEntry(rootDir: string, entry: FileIndexEntry): void {
  // Re-insert so the entry becomes most-recently-used, then evict LRU overflow.
  FILE_INDEX_CACHE.delete(rootDir);
  FILE_INDEX_CACHE.set(rootDir, entry);
  while (FILE_INDEX_CACHE.size > FILE_INDEX_MAX_ROOTS) {
    const oldest = FILE_INDEX_CACHE.keys().next().value;
    if (oldest === undefined) break;
    FILE_INDEX_CACHE.delete(oldest);
  }
}

function isIndexableDirSegment(segment: string): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.startsWith('.') &&
    !SKIP_WALK_DIRS.has(segment)
  );
}

function isIndexableDirRel(rel: string): boolean {
  return rel.split('/').every(isIndexableDirSegment);
}

/** Derive parent directories from git file paths with zero extra filesystem reads. */
function deriveDirectoriesFromFiles(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const rel of files) {
    const parts = rel.replace(/\\/g, '/').split('/');
    for (let index = 1; index < parts.length; index += 1) {
      const candidate = parts.slice(0, index).join('/');
      if (isIndexableDirRel(candidate)) dirs.add(candidate);
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b));
}

async function loadRootRelIndex(rootDir: string): Promise<RootFileIndex> {
  // Capture the signature BEFORE loading: a change mid-load then mismatches on
  // the next check and simply triggers one more refresh, never a stale pin.
  const mtimeSig = await rootMtimeSig(rootDir);
  const now = Date.now();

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

  let dirs: string[];
  if (files === null) {
    const walkedFiles: string[] = [];
    const walkedDirs: string[] = [];
    const queue: Array<{ abs: string; rel: string; depth: number }> = [{ abs: rootDir, rel: '', depth: 0 }];
    let head = 0;
    while (head < queue.length && walkedFiles.length < 3000) {
      const current = queue[head++];
      if (!current) break;
      const dirents = await readdir(current.abs, { withFileTypes: true }).catch(() => []);
      for (const entry of dirents) {
        if (entry.name === '.' || entry.name === '..') continue;
        if (entry.isDirectory()) {
          if (current.depth >= 7 || !isIndexableDirSegment(entry.name)) continue;
          const nextRel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`;
          if (walkedDirs.length < 3000) walkedDirs.push(nextRel);
          queue.push({ abs: join(current.abs, entry.name), rel: nextRel, depth: current.depth + 1 });
        } else if (entry.isFile()) {
          walkedFiles.push(current.rel === '' ? entry.name : `${current.rel}/${entry.name}`);
          if (walkedFiles.length >= 3000) break;
        }
      }
    }
    files = walkedFiles;
    dirs = walkedDirs;
  } else {
    dirs = deriveDirectoriesFromFiles(files);
  }

  const index: RootFileIndex = { files, dirs };
  storeFileIndexEntry(rootDir, { at: now, ...index, mtimeSig });
  return index;
}

/** Coalesced load: concurrent cold misses (and background refreshes) share one walk. */
function refreshRootRelIndex(rootDir: string): Promise<RootFileIndex> {
  const pending = FILE_INDEX_INFLIGHT.get(rootDir);
  if (pending !== undefined) return pending;
  const load = loadRootRelIndex(rootDir);
  FILE_INDEX_INFLIGHT.set(rootDir, load);
  const forget = (): void => {
    if (FILE_INDEX_INFLIGHT.get(rootDir) === load) FILE_INDEX_INFLIGHT.delete(rootDir);
  };
  void load.then(forget, forget);
  return load;
}

async function collectRootRelIndex(rootDir: string): Promise<RootFileIndex> {
  const cached = FILE_INDEX_CACHE.get(rootDir);
  if (cached === undefined) {
    return refreshRootRelIndex(rootDir);
  }

  // LRU: a hit makes this root most-recently-used.
  FILE_INDEX_CACHE.delete(rootDir);
  FILE_INDEX_CACHE.set(rootDir, cached);

  if (Date.now() - cached.at < FILE_INDEX_TTL_MS) {
    const sig = await rootMtimeSig(rootDir);
    // Unknown signatures (stat raced a delete) fall through to the TTL result;
    // a known change invalidates immediately but serves stale while refreshing.
    if (sig === null || cached.mtimeSig === null || sig === cached.mtimeSig) {
      return cached;
    }
  }

  // Stale-while-revalidate: serve the last good list now, refresh in the
  // background (coalesced). The next caller after the refresh sees fresh data.
  void refreshRootRelIndex(rootDir).catch(() => {});
  return cached;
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
 * List & fuzzy-search files and (unless disabled) directories under `cwd`
 * (plus any secondary workspace folders) for `@` mention autocomplete.
 */
export async function listWorkspaceFiles(input: {
  cwd: string;
  extraRoots?: readonly string[];
  query?: string;
  limit?: number;
  includeDirs?: boolean;
}): Promise<FsFilesResponse> {
  const primaryRoot = resolve(input.cwd);
  const primaryStat = await stat(primaryRoot).catch(() => null);
  if (!primaryStat?.isDirectory()) {
    throw new HttpError(400, 'INVALID_BODY', `not a directory: ${primaryRoot}`);
  }

  const limit = Math.min(50, Math.max(1, input.limit ?? 15));
  const includeDirs = input.includeDirs ?? true;
  const rawQuery = input.query?.trim() ?? '';
  const qLower = rawQuery.replace(/^@+/, '').replace(/\\/g, '/').toLowerCase();
  const plainQuery = qLower.replace(/\/+$/, '');
  const drillDown = qLower.endsWith('/') && plainQuery !== '';
  const emptyQuery = qLower === '';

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
      index: await collectRootRelIndex(root.dir),
    })),
  );

  const ranked: Array<{
    entry: FsFileEntry;
    score: number;
    primaryRank: number;
    depth: number;
    kindRank: number;
  }> = [];

  const addCandidate = (
    root: { dir: string; primary: boolean; label?: string },
    rel: string,
    isDir: boolean,
  ): void => {
    const normalizedRel = rel.replace(/\\/g, '/');
    const name = basename(normalizedRel) || normalizedRel;
    const relLower = normalizedRel.toLowerCase();
    const searchTarget = root.label ? `${root.label}/${normalizedRel}` : normalizedRel;

    let score = 0;
    if (!emptyQuery) {
      if (drillDown) {
        if (isDir && relLower === plainQuery) return;
        if (relLower.startsWith(qLower)) {
          const tail = relLower.slice(qLower.length);
          const directChild = tail !== '' && !tail.includes('/');
          score = directChild ? (isDir ? 0 : 1) : isDir ? 2 : 3;
        } else {
          const fuzzy = scoreFileMatch(searchTarget, name, plainQuery);
          if (fuzzy < 0) return;
          score = 10 + fuzzy;
        }
      } else {
        const fuzzy = scoreFileMatch(searchTarget, name, qLower);
        if (fuzzy < 0) return;
        score = fuzzy;
      }
    }

    const fullPath = join(root.dir, normalizedRel);
    const depth = normalizedRel.split('/').length;
    const entry: FsFileEntry = isDir
      ? {
          name,
          relPath: normalizedRel,
          mentionPath: root.primary ? `${normalizedRel}/` : `${fullPath}/`,
          fullPath,
          kind: 'directory',
          ...(root.label ? { rootLabel: root.label } : {}),
        }
      : {
          name,
          relPath: normalizedRel,
          mentionPath: root.primary ? normalizedRel : fullPath,
          fullPath,
          ...(root.label ? { rootLabel: root.label } : {}),
        };
    ranked.push({
      entry,
      score,
      primaryRank: root.primary ? 0 : 1,
      depth,
      kindRank: isDir ? 0 : 1,
    });
  };

  for (const { root, index } of rootLists) {
    for (const rel of index.files) addCandidate(root, rel, false);
    if (includeDirs) {
      for (const rel of index.dirs) addCandidate(root, rel, true);
    }
  }

  ranked.sort(
    (a, b) =>
      a.score - b.score ||
      a.primaryRank - b.primaryRank ||
      a.depth - b.depth ||
      a.kindRank - b.kindRank ||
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
