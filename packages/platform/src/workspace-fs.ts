/**
 * Workspace filesystem service shared by hosts (folder pickers, folder creation,
 * and file-mention search). Kept in `@dirijen/platform` so `@dirijen/web` routes
 * stay thin HTTP adapters and OS/git access goes through injectable ports.
 */

import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type FileEntry, type FileSystem, nodeFileSystem } from './fs.ts';
import { defaultGitRunner, type GitRunner } from './git.ts';

export interface WorkspaceFsDirEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
  isWorktree: boolean;
}

export interface WorkspaceFsDirsResponse {
  path: string;
  parent: string | null;
  home: string;
  entries: WorkspaceFsDirEntry[];
}

export interface WorkspaceFsFileEntry {
  name: string;
  relPath: string;
  mentionPath: string;
  fullPath: string;
  kind?: 'file' | 'directory';
  rootLabel?: string;
}

export interface WorkspaceFsFilesResponse {
  root: string;
  query: string;
  files: WorkspaceFsFileEntry[];
  truncated: boolean;
}

export class WorkspaceFsError extends Error {
  readonly code: 'INVALID_BODY' | 'INVALID_STATE';
  readonly status: 400 | 409;

  constructor(status: 400 | 409, code: 'INVALID_BODY' | 'INVALID_STATE', message: string) {
    super(message);
    this.name = 'WorkspaceFsError';
    this.status = status;
    this.code = code;
  }
}

export interface WorkspaceFsServiceOptions {
  readonly fs?: FileSystem;
  readonly git?: GitRunner;
  readonly homeDir?: () => string;
  readonly cwd?: () => string;
  readonly now?: () => number;
}

export interface WorkspaceFsService {
  listDirectoryFolders(rawPath?: string, fallbackPath?: string): Promise<WorkspaceFsDirsResponse>;
  createDirectory(
    parentRaw: string | undefined,
    rawName: string,
    fallbackPath?: string,
  ): Promise<WorkspaceFsDirsResponse>;
  listWorkspaceFiles(input: {
    cwd: string;
    extraRoots?: readonly string[];
    query?: string;
    limit?: number;
    includeDirs?: boolean;
  }): Promise<WorkspaceFsFilesResponse>;
}

interface RootFileIndex {
  readonly files: string[];
  readonly dirs: string[];
}

interface FileIndexEntry extends RootFileIndex {
  readonly at: number;
  readonly mtimeSig: number | null;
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

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isModuleDir(segment: string): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.startsWith('.') &&
    !SKIP_WALK_DIRS.has(segment)
  );
}

function isIndexableDirRel(rel: string): boolean {
  return rel.split('/').every(isModuleDir);
}

function deriveDirectoriesFromFiles(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const rel of files) {
    const parts = rel.replace(/\\/g, '/').split('/');
    for (let index = 1; index < parts.length; index += 1) {
      const candidate = parts.slice(0, index).join('/');
      if (isIndexableDirRel(candidate)) dirs.add(candidate);
    }
  }
  return [...dirs].sort(compareText);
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

async function gitStdout(
  git: GitRunner,
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
  maxBytes: number,
): Promise<string> {
  const result = await git.exec(cwd, args, { timeoutMs, maxBytes });
  if (!result.ok) throw new Error(result.message);
  if (result.exitCode !== 0) {
    throw new Error(result.stderr.trim() || `git ${args[0] ?? ''} exited with status ${result.exitCode}`);
  }
  return result.stdout;
}

export function createWorkspaceFsService(options: WorkspaceFsServiceOptions = {}): WorkspaceFsService {
  const fs = options.fs ?? nodeFileSystem;
  const git = options.git ?? defaultGitRunner;
  const homeDir = options.homeDir ?? homedir;
  const cwd = options.cwd ?? (() => process.cwd());
  const now = options.now ?? (() => Date.now());
  const fileIndexCache = new Map<string, FileIndexEntry>();
  const fileIndexInflight = new Map<string, Promise<RootFileIndex>>();

  const home = (): string => resolve(homeDir());

  const resolveBrowsePath = (rawPath: string | undefined, fallbackPath: string): string => {
    const homePath = home();
    const requested = rawPath?.trim();
    if (!requested || requested === '') return resolve(fallbackPath);
    if (requested === '~') return homePath;
    if (requested.startsWith('~/')) return resolve(join(homePath, requested.slice(2)));
    return resolve(requested);
  };

  const rootMtimeSig = async (rootDir: string): Promise<number | null> => {
    const info = await fs.stat(rootDir).catch(() => null);
    return info?.mtimeMs ?? null;
  };

  const storeFileIndexEntry = (rootDir: string, entry: FileIndexEntry): void => {
    fileIndexCache.delete(rootDir);
    fileIndexCache.set(rootDir, entry);
    while (fileIndexCache.size > FILE_INDEX_MAX_ROOTS) {
      const oldest = fileIndexCache.keys().next().value;
      if (oldest === undefined) break;
      fileIndexCache.delete(oldest);
    }
  };

  const loadRootRelIndex = async (rootDir: string): Promise<RootFileIndex> => {
    const mtimeSig = await rootMtimeSig(rootDir);
    const at = now();

    let files: string[] | null = null;
    try {
      const stdout = await gitStdout(
        git,
        rootDir,
        ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
        2500,
        4 * 1024 * 1024,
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
        const dirents: FileEntry[] = await fs.readdir(current.abs, { withFileTypes: true }).catch(() => []);
        for (const entry of dirents) {
          if (entry.name === '.' || entry.name === '..') continue;
          if (entry.isDirectory()) {
            if (current.depth >= 7 || !isModuleDir(entry.name)) continue;
            const nextRel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`;
            if (walkedDirs.length < 3000) walkedDirs.push(nextRel);
            queue.push({
              abs: join(current.abs, entry.name),
              rel: nextRel,
              depth: current.depth + 1,
            });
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
    storeFileIndexEntry(rootDir, { at, ...index, mtimeSig });
    return index;
  };

  const refreshRootRelIndex = (rootDir: string): Promise<RootFileIndex> => {
    const pending = fileIndexInflight.get(rootDir);
    if (pending !== undefined) return pending;
    const load = loadRootRelIndex(rootDir);
    fileIndexInflight.set(rootDir, load);
    const forget = (): void => {
      if (fileIndexInflight.get(rootDir) === load) fileIndexInflight.delete(rootDir);
    };
    void load.then(forget, forget);
    return load;
  };

  const collectRootRelIndex = async (rootDir: string): Promise<RootFileIndex> => {
    const cached = fileIndexCache.get(rootDir);
    if (cached === undefined) return refreshRootRelIndex(rootDir);

    fileIndexCache.delete(rootDir);
    fileIndexCache.set(rootDir, cached);

    if (now() - cached.at < FILE_INDEX_TTL_MS) {
      const sig = await rootMtimeSig(rootDir);
      if (sig === null || cached.mtimeSig === null || sig === cached.mtimeSig) return cached;
    }

    void refreshRootRelIndex(rootDir).catch(() => {});
    return cached;
  };

  const listDirectoryFolders = async (
    rawPath?: string,
    fallbackPath = cwd(),
  ): Promise<WorkspaceFsDirsResponse> => {
    const homePath = home();
    const target = resolveBrowsePath(rawPath, fallbackPath);

    const info = await fs.stat(target).catch(() => null);
    if (!info?.isDirectory()) {
      throw new WorkspaceFsError(400, 'INVALID_BODY', `not a directory: ${target}`);
    }

    const dirents = await fs.readdir(target, { withFileTypes: true }).catch((error) => {
      throw new WorkspaceFsError(400, 'INVALID_BODY', `cannot read directory '${target}': ${String(error)}`);
    });

    const dirs = dirents
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
      .sort((a, b) => compareText(a.name, b.name))
      .slice(0, 200);

    const entries: WorkspaceFsDirEntry[] = await Promise.all(
      dirs.map(async (dir) => {
        const full = join(target, dir.name);
        const gitMeta = await fs.stat(join(full, '.git')).catch(() => null);
        const isWorktree = gitMeta?.isFile() ?? false;
        const isGitRepo = (gitMeta?.isDirectory() ?? false) || isWorktree;
        return { name: dir.name, path: full, isGitRepo, isWorktree };
      }),
    );

    const parentDir = dirname(target);
    return {
      path: target,
      parent: parentDir !== target ? parentDir : null,
      home: homePath,
      entries,
    };
  };

  const createDirectory = async (
    parentRaw: string | undefined,
    rawName: string,
    fallbackPath = cwd(),
  ): Promise<WorkspaceFsDirsResponse> => {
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
      throw new WorkspaceFsError(400, 'INVALID_BODY', 'folder name must be a single visible path segment');
    }

    const info = await fs.stat(parent).catch(() => null);
    if (!info?.isDirectory()) {
      throw new WorkspaceFsError(400, 'INVALID_BODY', `not a directory: ${parent}`);
    }

    const target = join(parent, name);
    try {
      await fs.mkdir(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        throw new WorkspaceFsError(409, 'INVALID_STATE', `'${name}' already exists in ${parent}`);
      }
      throw new WorkspaceFsError(400, 'INVALID_BODY', `cannot create folder '${name}': ${String(error)}`);
    }

    return listDirectoryFolders(target);
  };

  const listWorkspaceFiles = async (input: {
    cwd: string;
    extraRoots?: readonly string[];
    query?: string;
    limit?: number;
    includeDirs?: boolean;
  }): Promise<WorkspaceFsFilesResponse> => {
    const primaryRoot = resolve(input.cwd);
    const primaryStat = await fs.stat(primaryRoot).catch(() => null);
    if (!primaryStat?.isDirectory()) {
      throw new WorkspaceFsError(400, 'INVALID_BODY', `not a directory: ${primaryRoot}`);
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
      const extraStat = await fs.stat(resolvedExtra).catch(() => null);
      if (!extraStat?.isDirectory()) continue;
      seenRoots.add(resolvedExtra);
      roots.push({
        dir: resolvedExtra,
        primary: false,
        label: basename(resolvedExtra) || resolvedExtra,
      });
      if (roots.length >= 6) break;
    }

    const rootLists = await Promise.all(
      roots.map(async (root) => ({
        root,
        index: await collectRootRelIndex(root.dir),
      })),
    );

    const ranked: Array<{
      entry: WorkspaceFsFileEntry;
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
      const entry: WorkspaceFsFileEntry = isDir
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
        compareText(a.entry.relPath, b.entry.relPath),
    );

    return {
      root: primaryRoot,
      query: rawQuery,
      files: ranked.slice(0, limit).map((item) => item.entry),
      truncated: ranked.length > limit,
    };
  };

  return { listDirectoryFolders, createDirectory, listWorkspaceFiles };
}

const defaultService = createWorkspaceFsService();

export function listDirectoryFolders(
  rawPath?: string,
  fallbackPath?: string,
): Promise<WorkspaceFsDirsResponse> {
  return defaultService.listDirectoryFolders(rawPath, fallbackPath);
}

export function createDirectory(
  parentRaw: string | undefined,
  rawName: string,
  fallbackPath?: string,
): Promise<WorkspaceFsDirsResponse> {
  return defaultService.createDirectory(parentRaw, rawName, fallbackPath);
}

export function listWorkspaceFiles(input: {
  cwd: string;
  extraRoots?: readonly string[];
  query?: string;
  limit?: number;
  includeDirs?: boolean;
}): Promise<WorkspaceFsFilesResponse> {
  return defaultService.listWorkspaceFiles(input);
}
