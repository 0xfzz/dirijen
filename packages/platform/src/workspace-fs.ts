/**
 * Workspace filesystem service shared by hosts (folder pickers, folder creation,
 * and file-mention search). Kept in `@dirijen/platform` so `@dirijen/web` routes
 * stay thin HTTP adapters and OS/git access goes through injectable ports.
 */

import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type FileEntry, type FileSystem, nodeFileSystem } from './fs.ts';
import { defaultGitRunner, type GitRunner } from './git.ts';
import { type CanonicalGitPathContext, gitStdout, validateGitFile } from './workspace-git-paths.ts';
import { compareText, deriveDirectoriesFromFiles, normalizeLimit } from './workspace-indexing.ts';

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

/** Transport-agnostic failure kinds for workspace filesystem operations. */
export type WorkspaceFsErrorKind = 'invalid-input' | 'conflict';

export class WorkspaceFsError extends Error {
  readonly kind: WorkspaceFsErrorKind;
  /** @deprecated Legacy error-code transport mapping; branch on `kind` instead. */
  readonly code: 'INVALID_BODY' | 'INVALID_STATE';
  /** @deprecated Legacy HTTP status mapping kept for existing adapters; branch on `kind` instead. */
  readonly status: 400 | 409;

  constructor(kind: WorkspaceFsErrorKind, message: string);
  /** @deprecated Legacy constructor retained for compatibility; prefer `(kind, message)`. */
  constructor(status: 400 | 409, code: 'INVALID_BODY' | 'INVALID_STATE', message: string);
  constructor(a: WorkspaceFsErrorKind | 400 | 409, b: string, c?: string) {
    const legacy = typeof a === 'number';
    const kind: WorkspaceFsErrorKind = legacy ? (a === 409 ? 'conflict' : 'invalid-input') : a;
    const message = legacy ? (c ?? b) : b;
    super(message);
    this.name = 'WorkspaceFsError';
    this.kind = kind;
    this.code = kind === 'conflict' ? 'INVALID_STATE' : 'INVALID_BODY';
    this.status = kind === 'conflict' ? 409 : 400;
  }
}

/** Directory names skipped by the workspace file indexer and fallback walker. */
export const DEFAULT_WORKSPACE_SKIP_DIRS = [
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
] as const;

/** Default workspace browse/search limits; every field is overridable per service. */
export const DEFAULT_WORKSPACE_FS_LIMITS = {
  /** Max directory entries returned by `listDirectoryFolders`. */
  folderListLimit: 200,
  /** Default `limit` for `listWorkspaceFiles`. */
  defaultFileLimit: 15,
  /** Maximum accepted `limit` for `listWorkspaceFiles`. */
  maxFileLimit: 50,
  /** Max roots (primary + extra) indexed per query. */
  maxRoots: 6,
  /** Max root indexes retained in the LRU cache. */
  cacheMaxRoots: 24,
  /** File-index cache TTL in milliseconds. */
  cacheTtlMs: 5000,
  /** Git `ls-files` timeout in milliseconds. */
  gitTimeoutMs: 2500,
  /** Git `ls-files` max stdout bytes (4 MiB). */
  gitMaxBytes: 4 * 1024 * 1024,
  /** Max files consumed from `git ls-files` output. */
  gitMaxFiles: 6000,
  /** Max files collected by the filesystem-walk fallback. */
  walkMaxFiles: 3000,
  /** Max directories collected by the filesystem-walk fallback. */
  walkMaxDirs: 3000,
  /** Max directory depth traversed by the filesystem-walk fallback. */
  walkMaxDepth: 7,
} as const;

export interface WorkspaceFsLimits {
  /** Directory names skipped during indexing/walking. Replaces defaults when set. */
  readonly skipDirs?: readonly string[] | undefined;
  readonly folderListLimit?: number | undefined;
  readonly defaultFileLimit?: number | undefined;
  readonly maxFileLimit?: number | undefined;
  readonly maxRoots?: number | undefined;
  readonly cacheMaxRoots?: number | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly gitTimeoutMs?: number | undefined;
  readonly gitMaxBytes?: number | undefined;
  readonly gitMaxFiles?: number | undefined;
  readonly walkMaxFiles?: number | undefined;
  readonly walkMaxDirs?: number | undefined;
  readonly walkMaxDepth?: number | undefined;
}

export interface WorkspaceFsServiceOptions extends WorkspaceFsLimits {
  readonly fs?: FileSystem;
  readonly git?: GitRunner;
  readonly homeDir?: () => string;
  readonly cwd?: () => string;
  readonly now?: () => number;
}

/** Alias for {@link WorkspaceFsServiceOptions} emphasizing limit overrides. */
export type WorkspaceFsOptions = WorkspaceFsServiceOptions;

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

function isModuleDir(segment: string, skipDirs: ReadonlySet<string>): boolean {
  return (
    segment !== '' &&
    segment !== '.' &&
    segment !== '..' &&
    !segment.startsWith('.') &&
    !skipDirs.has(segment)
  );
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

interface WorkspaceWalkLimits {
  readonly skipDirs: ReadonlySet<string>;
  readonly walkMaxFiles: number;
  readonly walkMaxDirs: number;
  readonly walkMaxDepth: number;
}

interface WorkspaceWalkEntry {
  abs: string;
  rel: string;
  depth: number;
}

interface WorkspaceWalkState {
  files: string[];
  dirs: string[];
  queue: WorkspaceWalkEntry[];
}

function appendWorkspaceWalkEntry(
  state: WorkspaceWalkState,
  current: WorkspaceWalkEntry,
  entry: FileEntry,
  limits: WorkspaceWalkLimits,
): boolean {
  if (entry.name === '.' || entry.name === '..') return true;
  const rel = current.rel === '' ? entry.name : `${current.rel}/${entry.name}`;
  if (entry.isDirectory()) {
    if (current.depth >= limits.walkMaxDepth || !isModuleDir(entry.name, limits.skipDirs)) return true;
    if (state.dirs.length < limits.walkMaxDirs) state.dirs.push(rel);
    state.queue.push({ abs: join(current.abs, entry.name), rel, depth: current.depth + 1 });
    return true;
  }
  if (!entry.isFile()) return true;
  state.files.push(rel);
  return state.files.length < limits.walkMaxFiles;
}

async function walkRootRelIndex(
  fs: FileSystem,
  rootDir: string,
  limits: WorkspaceWalkLimits,
): Promise<RootFileIndex> {
  const state: WorkspaceWalkState = {
    files: [],
    dirs: [],
    queue: [{ abs: rootDir, rel: '', depth: 0 }],
  };
  let head = 0;
  while (head < state.queue.length && state.files.length < limits.walkMaxFiles) {
    const current = state.queue[head++];
    if (!current) break;
    const dirents: FileEntry[] = await fs.readdir(current.abs, { withFileTypes: true }).catch(() => []);
    for (const entry of dirents) {
      if (!appendWorkspaceWalkEntry(state, current, entry, limits)) break;
    }
  }
  return { files: state.files, dirs: state.dirs };
}

interface WorkspaceRootRef {
  dir: string;
  primary: boolean;
  label?: string;
}

interface WorkspaceRootList {
  root: WorkspaceRootRef;
  index: RootFileIndex;
}

interface WorkspaceFileQuery {
  qLower: string;
  plainQuery: string;
  drillDown: boolean;
  emptyQuery: boolean;
}

interface RankedWorkspaceFile {
  entry: WorkspaceFsFileEntry;
  score: number;
  primaryRank: number;
  depth: number;
  kindRank: number;
}

function normalizeWorkspaceFileQuery(query: string | undefined): WorkspaceFileQuery {
  const qLower = (query?.trim() ?? '').replace(/^@+/, '').replace(/\\/g, '/').toLowerCase();
  const plainQuery = qLower.replace(/\/+$/, '');
  return {
    qLower,
    plainQuery,
    drillDown: qLower.endsWith('/') && plainQuery !== '',
    emptyQuery: qLower === '',
  };
}

function scoreDrillDownCandidate(
  searchTarget: string,
  name: string,
  normalizedRel: string,
  isDir: boolean,
  query: WorkspaceFileQuery,
): number | undefined {
  const relLower = normalizedRel.toLowerCase();
  if (isDir && relLower === query.plainQuery) return undefined;
  if (relLower.startsWith(query.qLower)) {
    const tail = relLower.slice(query.qLower.length);
    const directChild = tail !== '' && !tail.includes('/');
    return directChild ? (isDir ? 0 : 1) : isDir ? 2 : 3;
  }
  const fuzzy = scoreFileMatch(searchTarget, name, query.plainQuery);
  return fuzzy < 0 ? undefined : 10 + fuzzy;
}

function workspaceCandidateScore(
  root: WorkspaceRootRef,
  normalizedRel: string,
  name: string,
  isDir: boolean,
  query: WorkspaceFileQuery,
): number | undefined {
  if (query.emptyQuery) return 0;
  const searchTarget = root.label ? `${root.label}/${normalizedRel}` : normalizedRel;
  if (query.drillDown) return scoreDrillDownCandidate(searchTarget, name, normalizedRel, isDir, query);
  const score = scoreFileMatch(searchTarget, name, query.qLower);
  return score < 0 ? undefined : score;
}

function rankWorkspaceCandidate(
  root: WorkspaceRootRef,
  rel: string,
  isDir: boolean,
  query: WorkspaceFileQuery,
): RankedWorkspaceFile | undefined {
  const normalizedRel = rel.replace(/\\/g, '/');
  const name = basename(normalizedRel) || normalizedRel;
  const score = workspaceCandidateScore(root, normalizedRel, name, isDir, query);
  if (score === undefined) return undefined;
  const fullPath = join(root.dir, normalizedRel);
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
  return {
    entry,
    score,
    primaryRank: root.primary ? 0 : 1,
    depth: normalizedRel.split('/').length,
    kindRank: isDir ? 0 : 1,
  };
}

function rankWorkspaceCandidates(
  roots: readonly WorkspaceRootList[],
  query: WorkspaceFileQuery,
  includeDirs: boolean,
): RankedWorkspaceFile[] {
  const ranked: RankedWorkspaceFile[] = [];
  for (const { root, index } of roots) {
    for (const rel of index.files) {
      const candidate = rankWorkspaceCandidate(root, rel, false, query);
      if (candidate) ranked.push(candidate);
    }
    if (includeDirs) {
      for (const rel of index.dirs) {
        const candidate = rankWorkspaceCandidate(root, rel, true, query);
        if (candidate) ranked.push(candidate);
      }
    }
  }
  return ranked.sort(
    (a, b) =>
      a.score - b.score ||
      a.primaryRank - b.primaryRank ||
      a.depth - b.depth ||
      a.kindRank - b.kindRank ||
      a.entry.relPath.length - b.entry.relPath.length ||
      compareText(a.entry.relPath, b.entry.relPath),
  );
}

interface WorkspaceBrowseContext {
  fs: FileSystem;
  homeDir: () => string;
  cwd: () => string;
  folderListLimit: number;
}

function resolveWorkspaceBrowsePath(
  rawPath: string | undefined,
  fallbackPath: string,
  homePath: string,
): string {
  const requested = rawPath?.trim();
  if (!requested || requested === '') return resolve(fallbackPath);
  if (requested === '~') return homePath;
  if (requested.startsWith('~/')) return resolve(join(homePath, requested.slice(2)));
  return resolve(requested);
}

async function listWorkspaceDirectoryFolders(
  context: WorkspaceBrowseContext,
  rawPath?: string,
  fallbackPath?: string,
): Promise<WorkspaceFsDirsResponse> {
  const homePath = resolve(context.homeDir());
  const target = resolveWorkspaceBrowsePath(rawPath, fallbackPath ?? context.cwd(), homePath);
  const info = await context.fs.stat(target).catch(() => null);
  if (!info?.isDirectory()) {
    throw new WorkspaceFsError('invalid-input', `not a directory: ${target}`);
  }
  const dirents = await context.fs.readdir(target, { withFileTypes: true }).catch((error) => {
    throw new WorkspaceFsError('invalid-input', `cannot read directory '${target}': ${String(error)}`);
  });
  const dirs = dirents
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules')
    .sort((a, b) => compareText(a.name, b.name))
    .slice(0, context.folderListLimit);
  const entries: WorkspaceFsDirEntry[] = await Promise.all(
    dirs.map(async (dir) => {
      const full = join(target, dir.name);
      const gitMeta = await context.fs.stat(join(full, '.git')).catch(() => null);
      const isWorktree = gitMeta?.isFile() ?? false;
      const isGitRepo = (gitMeta?.isDirectory() ?? false) || isWorktree;
      return { name: dir.name, path: full, isGitRepo, isWorktree };
    }),
  );
  const parentDir = dirname(target);
  return { path: target, parent: parentDir !== target ? parentDir : null, home: homePath, entries };
}

function validWorkspaceFolderName(name: string): boolean {
  return !(
    name === '' ||
    name === '.' ||
    name === '..' ||
    name.startsWith('.') ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0')
  );
}

async function createWorkspaceDirectory(
  context: WorkspaceBrowseContext,
  parentRaw: string | undefined,
  rawName: string,
  fallbackPath?: string,
): Promise<WorkspaceFsDirsResponse> {
  const parent = resolveWorkspaceBrowsePath(
    parentRaw,
    fallbackPath ?? context.cwd(),
    resolve(context.homeDir()),
  );
  const name = rawName.trim();
  if (!validWorkspaceFolderName(name)) {
    throw new WorkspaceFsError('invalid-input', 'folder name must be a single visible path segment');
  }
  const info = await context.fs.stat(parent).catch(() => null);
  if (!info?.isDirectory()) {
    throw new WorkspaceFsError('invalid-input', `not a directory: ${parent}`);
  }
  const target = join(parent, name);
  try {
    await context.fs.mkdir(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      throw new WorkspaceFsError('conflict', `'${name}' already exists in ${parent}`);
    }
    throw new WorkspaceFsError('invalid-input', `cannot create folder '${name}': ${String(error)}`);
  }
  return listWorkspaceDirectoryFolders(context, target);
}

export function createWorkspaceFsService(options: WorkspaceFsOptions = {}): WorkspaceFsService {
  const fs = options.fs ?? nodeFileSystem;
  const git = options.git ?? defaultGitRunner;
  const homeDir = options.homeDir ?? homedir;
  const cwd = options.cwd ?? (() => process.cwd());
  const now = options.now ?? (() => Date.now());
  const limits = {
    skipDirs: new Set(options.skipDirs ?? DEFAULT_WORKSPACE_SKIP_DIRS),
    folderListLimit: normalizeLimit(options.folderListLimit, DEFAULT_WORKSPACE_FS_LIMITS.folderListLimit),
    defaultFileLimit: normalizeLimit(options.defaultFileLimit, DEFAULT_WORKSPACE_FS_LIMITS.defaultFileLimit),
    maxFileLimit: normalizeLimit(options.maxFileLimit, DEFAULT_WORKSPACE_FS_LIMITS.maxFileLimit),
    maxRoots: normalizeLimit(options.maxRoots, DEFAULT_WORKSPACE_FS_LIMITS.maxRoots),
    cacheMaxRoots: normalizeLimit(options.cacheMaxRoots, DEFAULT_WORKSPACE_FS_LIMITS.cacheMaxRoots, 0),
    cacheTtlMs: normalizeLimit(options.cacheTtlMs, DEFAULT_WORKSPACE_FS_LIMITS.cacheTtlMs, 0),
    gitTimeoutMs: normalizeLimit(options.gitTimeoutMs, DEFAULT_WORKSPACE_FS_LIMITS.gitTimeoutMs, 0),
    gitMaxBytes: normalizeLimit(options.gitMaxBytes, DEFAULT_WORKSPACE_FS_LIMITS.gitMaxBytes),
    gitMaxFiles: normalizeLimit(options.gitMaxFiles, DEFAULT_WORKSPACE_FS_LIMITS.gitMaxFiles, 0),
    walkMaxFiles: normalizeLimit(options.walkMaxFiles, DEFAULT_WORKSPACE_FS_LIMITS.walkMaxFiles, 0),
    walkMaxDirs: normalizeLimit(options.walkMaxDirs, DEFAULT_WORKSPACE_FS_LIMITS.walkMaxDirs, 0),
    walkMaxDepth: normalizeLimit(options.walkMaxDepth, DEFAULT_WORKSPACE_FS_LIMITS.walkMaxDepth, 0),
  };
  const fileIndexCache = new Map<string, FileIndexEntry>();
  const fileIndexInflight = new Map<string, Promise<RootFileIndex>>();

  const validateGitFiles = async (rootDir: string, rawFiles: readonly string[]): Promise<string[] | null> => {
    const canonicalRoot = await fs.realpath(rootDir).catch(() => undefined);
    if (canonicalRoot === undefined) return null;
    const context: CanonicalGitPathContext = { fs, canonicalRoot };
    const files: string[] = [];
    for (const raw of rawFiles) {
      const valid = await validateGitFile(context, raw);
      if (valid !== undefined) files.push(valid);
    }
    return files;
  };

  const rootMtimeSig = async (rootDir: string): Promise<number | null> => {
    const info = await fs.stat(rootDir).catch(() => null);
    return info?.mtimeMs ?? null;
  };

  const storeFileIndexEntry = (rootDir: string, entry: FileIndexEntry): void => {
    fileIndexCache.delete(rootDir);
    fileIndexCache.set(rootDir, entry);
    while (fileIndexCache.size > limits.cacheMaxRoots) {
      const oldest = fileIndexCache.keys().next().value;
      if (oldest === undefined) break;
      fileIndexCache.delete(oldest);
    }
  };

  const readGitFiles = async (rootDir: string): Promise<string[] | null> => {
    try {
      const stdout = await gitStdout(
        git,
        rootDir,
        ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
        limits.gitTimeoutMs,
        limits.gitMaxBytes,
      );
      const rawFiles = stdout
        .split('\0')
        .filter((entry) => entry !== '')
        .slice(0, limits.gitMaxFiles);
      return await validateGitFiles(rootDir, rawFiles);
    } catch {
      return null;
    }
  };

  const loadRootRelIndex = async (rootDir: string): Promise<RootFileIndex> => {
    const mtimeSig = await rootMtimeSig(rootDir);
    const at = now();
    const files = await readGitFiles(rootDir);
    const index =
      files === null
        ? await walkRootRelIndex(fs, rootDir, limits)
        : {
            files,
            dirs: deriveDirectoriesFromFiles(files, (rel) =>
              rel.split('/').every((segment) => isModuleDir(segment, limits.skipDirs)),
            ),
          };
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

    if (now() - cached.at < limits.cacheTtlMs) {
      const sig = await rootMtimeSig(rootDir);
      if (sig === null || cached.mtimeSig === null || sig === cached.mtimeSig) return cached;
    }

    void refreshRootRelIndex(rootDir).then(
      () => undefined,
      () => undefined,
    );
    return cached;
  };

  const browse: WorkspaceBrowseContext = { fs, homeDir, cwd, folderListLimit: limits.folderListLimit };
  const listDirectoryFolders = async (
    rawPath?: string,
    fallbackPath = cwd(),
  ): Promise<WorkspaceFsDirsResponse> => listWorkspaceDirectoryFolders(browse, rawPath, fallbackPath);

  const createDirectory = async (
    parentRaw: string | undefined,
    rawName: string,
    fallbackPath = cwd(),
  ): Promise<WorkspaceFsDirsResponse> => createWorkspaceDirectory(browse, parentRaw, rawName, fallbackPath);

  const resolveWorkspaceRoots = async (
    primaryRoot: string,
    extraRoots: readonly string[] | undefined,
  ): Promise<WorkspaceRootRef[]> => {
    const seenRoots = new Set<string>([primaryRoot]);
    const roots: WorkspaceRootRef[] = [{ dir: primaryRoot, primary: true }];
    for (const extra of extraRoots ?? []) {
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
      if (roots.length >= limits.maxRoots) break;
    }
    return roots;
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
      throw new WorkspaceFsError('invalid-input', `not a directory: ${primaryRoot}`);
    }
    const limit = Math.min(limits.maxFileLimit, Math.max(1, input.limit ?? limits.defaultFileLimit));
    const query = normalizeWorkspaceFileQuery(input.query);
    const roots = await resolveWorkspaceRoots(primaryRoot, input.extraRoots);
    const rootLists: WorkspaceRootList[] = await Promise.all(
      roots.map(async (root) => ({ root, index: await collectRootRelIndex(root.dir) })),
    );
    const ranked = rankWorkspaceCandidates(rootLists, query, input.includeDirs ?? true);
    return {
      root: primaryRoot,
      query: input.query?.trim() ?? '',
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
