/**
 * DIRECT — exercises `packages/platform/src/workspace-fs.ts`
 * (`createWorkspaceFsService`: folder browsing/creation, tilde resolution,
 * file search ranking, drill-down, extra roots, limits, git index cache and
 * filesystem-walk fallback) over injected `FileSystem`/`GitRunner` fakes.
 *
 * @covers packages/platform/src/workspace-fs.ts
 *
 * State: `lastCase` selects a scenario; `caseHolds` records its evaluation.
 * Bounds: fixed virtual directory trees, git `ls-files` outputs and root mtimes;
 * limits 1..50; no host I/O.
 * No constraints or symmetry reductions.
 * Exclusions: the default-singleton wrappers (`defaultService`,
 * `listDirectoryFolders`/`createDirectory`/`listWorkspaceFiles` top-level
 * re-exports importing `nodeFileSystem`/`defaultGitRunner`), real OS path
 * normalization of relative inputs/Windows separators (POSIX absolute paths
 * only), locale/diacritic collation differences beyond ASCII, unbounded
 * walk/index caps (3000/6000 entries, depth 7, 24 roots).
 */

import type { FileEntry, FileStat, FileSystem } from '../src/fs.ts';
import type { GitRunner } from '../src/git.ts';
import { createWorkspaceFsService, WorkspaceFsError } from '../src/workspace-fs.ts';

type CaseId =
  | 'list_dirs_basic'
  | 'list_dirs_tilde_and_errors'
  | 'create_dir_rules'
  | 'workspace_query_scoring'
  | 'workspace_drilldown'
  | 'workspace_extra_roots'
  | 'workspace_limits'
  | 'workspace_cache_reuse'
  | 'workspace_walk_fallback';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

type Kind = 'dir' | 'file' | 'symlink';

interface World {
  readonly service: ReturnType<typeof createWorkspaceFsService>;
  readonly gitCalls: Array<{ cwd: string | undefined; args: string[] }>;
  readonly mkdirs: string[];
  readonly setMtime: (path: string, mtimeMs: number) => void;
  readonly setGit: (handler: (cwd: string | undefined) => string) => void;
}

const makeWorld = (opts: {
  dirs: Record<string, number>;
  files?: Record<string, number>;
  listings: Record<string, Array<{ name: string; kind: Kind }>>;
  gitFiles?: (cwd: string | undefined) => string | null;
  gitFail?: boolean;
  mkdirError?: Record<string, string>;
  now?: () => number;
}): World => {
  const stats: Record<string, { kind: Kind; mtimeMs: number }> = {};
  for (const [path, mtime] of Object.entries(opts.dirs)) stats[path] = { kind: 'dir', mtimeMs: mtime };
  for (const [path, mtime] of Object.entries(opts.files ?? {}))
    stats[path] = { kind: 'file', mtimeMs: mtime };
  const gitCalls: Array<{ cwd: string | undefined; args: string[] }> = [];
  const mkdirs: string[] = [];
  let gitHandler = opts.gitFiles ?? (() => null);
  const statObj = (entry: { kind: Kind; mtimeMs: number }): FileStat => ({
    isDirectory: () => entry.kind === 'dir',
    isFile: () => entry.kind === 'file',
    isSymbolicLink: () => entry.kind === 'symlink',
    size: 0,
    mtimeMs: entry.mtimeMs,
  });
  const fs: FileSystem = {
    readFile: async () => {
      throw new Error('unused');
    },
    writeFile: async () => {},
    appendFile: async () => {},
    readdir: (async (path: string, readOpts?: { withFileTypes?: boolean }) => {
      const entries = opts.listings[path];
      if (entries === undefined) throw new Error('ENOENT');
      if (readOpts?.withFileTypes === true) {
        return entries.map((entry): FileEntry => {
          const stat = stats[`${path === '/' ? '' : path}/${entry.name}`];
          const kind = stat?.kind ?? entry.kind;
          return {
            name: entry.name,
            isDirectory: () => kind === 'dir',
            isFile: () => kind === 'file',
            isSymbolicLink: () => kind === 'symlink',
          };
        });
      }
      return entries.map((entry) => entry.name);
    }) as FileSystem['readdir'],
    stat: async (path: string) => {
      const entry = stats[path];
      if (entry === undefined) throw new Error('ENOENT');
      return statObj(entry);
    },
    lstat: async (path: string) => {
      const entry = stats[path];
      if (entry === undefined) throw new Error('ENOENT');
      return statObj(entry);
    },
    realpath: async (path: string) => {
      const entry = stats[path];
      if (entry === undefined) throw new Error('ENOENT');
      return path;
    },
    mkdir: async (path: string) => {
      const failure = opts.mkdirError?.[path];
      if (failure !== undefined) {
        const error = new Error(failure) as NodeJS.ErrnoException;
        error.code = failure;
        throw error;
      }
      if (stats[path]?.kind === 'dir') {
        const error = new Error('exists') as NodeJS.ErrnoException;
        error.code = 'EEXIST';
        throw error;
      }
      mkdirs.push(path);
      stats[path] = { kind: 'dir', mtimeMs: 100 };
      opts.listings[path] = [];
    },
    mkdtemp: async () => {
      throw new Error('unused');
    },
    rename: async () => {},
    cp: async () => {},
    rm: async () => {},
    unlink: async () => {},
    open: async () => {
      throw new Error('unused');
    },
    chmod: async () => {},
    access: async () => {},
    existsSync: () => false,
    readFileSync: () => '',
  } as unknown as FileSystem;
  const git: GitRunner = {
    exec: async (cwd, args) => {
      gitCalls.push({ cwd, args: [...args] });
      if (opts.gitFail === true) {
        return { ok: false, code: 'cap', message: 'git failed' };
      }
      const stdout = gitHandler(cwd);
      if (stdout === null) {
        return { ok: false, code: 'timeout', message: 'git timed out' };
      }
      return { ok: true, exitCode: 0, stdout, stderr: '', truncated: false };
    },
  };
  const service = createWorkspaceFsService({
    fs,
    git,
    homeDir: () => '/home/user',
    cwd: () => '/work',
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  return {
    service,
    gitCalls,
    mkdirs,
    setMtime: (path, mtimeMs) => {
      const entry = stats[path];
      if (entry !== undefined) entry.mtimeMs = mtimeMs;
    },
    setGit: (handler) => {
      gitHandler = handler;
    },
  };
};

const baseListing = (
  workEntries: Array<{ name: string; kind: Kind }>,
): Record<string, Array<{ name: string; kind: Kind }>> => ({
  '/work': workEntries,
  '/home/user': [{ name: 'projects', kind: 'dir' }],
  '/home/user/projects': [],
  '/': [{ name: 'work', kind: 'dir' }],
  '/work/newfolder': [],
});

const isBadBody = (error: unknown): boolean =>
  error instanceof WorkspaceFsError &&
  error.kind === 'invalid-input' &&
  error.status === 400 &&
  error.code === 'INVALID_BODY';

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'list_dirs_basic') {
    const world = makeWorld({
      dirs: {
        '/work': 111,
        '/work/alpha': 100,
        '/work/alpha/.git': 100,
        '/work/beta': 100,
        '/work/mid': 100,
        '/work/zeta': 100,
        '/work/.hidden': 100,
        '/work/node_modules': 100,
      },
      files: { '/work/file.txt': 100, '/work/beta/.git': 100 },
      listings: baseListing([
        { name: 'zeta', kind: 'dir' },
        { name: 'alpha', kind: 'dir' },
        { name: '.hidden', kind: 'dir' },
        { name: 'beta', kind: 'dir' },
        { name: 'mid', kind: 'dir' },
        { name: 'node_modules', kind: 'dir' },
        { name: 'file.txt', kind: 'file' },
      ]),
    });
    const res = await world.service.listDirectoryFolders(undefined, '/work');
    if (res.path !== '/work' || res.parent !== '/') return false;
    if (res.home !== '/home/user') return false;
    if (res.entries.map((entry) => entry.name).join(',') !== 'alpha,beta,mid,zeta') return false;
    const alpha = res.entries.find((entry) => entry.name === 'alpha');
    const beta = res.entries.find((entry) => entry.name === 'beta');
    const mid = res.entries.find((entry) => entry.name === 'mid');
    if (alpha === undefined || beta === undefined || mid === undefined) return false;
    if (!alpha.isGitRepo || alpha.isWorktree) return false;
    if (!beta.isGitRepo || !beta.isWorktree) return false;
    if (mid.isGitRepo || mid.isWorktree) return false;
    if (alpha.path !== '/work/alpha') return false;
    return true;
  }
  if (id === 'list_dirs_tilde_and_errors') {
    const world = makeWorld({
      dirs: {
        '/': 1,
        '/work': 100,
        '/home/user': 100,
        '/home/user/projects': 100,
      },
      listings: {
        '/': [],
        '/work': [],
        '/home/user': [{ name: 'projects', kind: 'dir' }],
        '/home/user/projects': [],
      },
    });
    const root = await world.service.listDirectoryFolders('/', '/work');
    if (root.path !== '/' || root.parent !== null || root.entries.length !== 0) return false;
    const home = await world.service.listDirectoryFolders('~', '/work');
    if (home.path !== '/home/user') return false;
    const sub = await world.service.listDirectoryFolders('~/projects', '/work');
    if (sub.path !== '/home/user/projects' || sub.parent !== '/home/user') return false;
    const blank = await world.service.listDirectoryFolders('   ', '/work');
    if (blank.path !== '/work') return false;

    const fileTarget = makeWorld({
      dirs: { '/work': 100 },
      files: { '/work/file.txt': 100 },
      listings: { '/work': [] },
    });
    let fileErr: unknown;
    try {
      await fileTarget.service.listDirectoryFolders('/work/file.txt', '/work');
    } catch (error) {
      fileErr = error;
    }
    if (!isBadBody(fileErr)) return false;
    const missingRead = makeWorld({ dirs: { '/work': 100 }, listings: {} });
    let readErr: unknown;
    try {
      await missingRead.service.listDirectoryFolders('/work', '/work');
    } catch (error) {
      readErr = error;
    }
    return isBadBody(readErr);
  }
  if (id === 'create_dir_rules') {
    const world = makeWorld({
      dirs: { '/work': 100, '/work/alpha': 100, '/work/fail': 100 },
      listings: baseListing([]),
      mkdirError: { '/work/fail/boom': 'EACCES' },
    });
    const invalid = ['', '.', '..', '.hidden', 'a/b', 'a\\b', 'a\0b'];
    for (const name of invalid) {
      let err: unknown;
      try {
        await world.service.createDirectory('/work', name, '/work');
      } catch (error) {
        err = error;
      }
      if (!isBadBody(err)) return false;
    }
    let missingParent: unknown;
    try {
      await world.service.createDirectory('/work/missing', 'x', '/work');
    } catch (error) {
      missingParent = error;
    }
    if (!isBadBody(missingParent)) return false;

    let existsErr: unknown;
    try {
      await world.service.createDirectory('/work', 'alpha', '/work');
    } catch (error) {
      existsErr = error;
    }
    if (!(existsErr instanceof WorkspaceFsError) || existsErr.kind !== 'conflict' || existsErr.status !== 409)
      return false;
    if (existsErr.code !== 'INVALID_STATE') return false;

    let mkdirFail: unknown;
    try {
      await world.service.createDirectory('/work/fail', 'boom', '/work');
    } catch (error) {
      mkdirFail = error;
    }
    if (!isBadBody(mkdirFail)) return false;

    const created = await world.service.createDirectory('/work', 'newfolder', '/work');
    if (created.path !== '/work/newfolder') return false;
    if (created.parent !== '/work') return false;
    if (created.entries.length !== 0) return false;
    return world.mkdirs.join('|') === '/work/newfolder';
  }
  if (id === 'workspace_query_scoring') {
    const files = ['app.ts', 'README.md', 'src/app.ts', 'x/app/index.ts', 'src/widget.ts', 'a/b/c.ts'];
    const listingFromFiles = (): Array<{ name: string; kind: Kind }> => {
      const names = new Set<string>();
      for (const rel of files) names.add(rel.split('/')[0] as string);
      return [...names].map((name) => ({ name, kind: files.includes(name) ? 'file' : 'dir' }));
    };
    const world = makeWorld({
      dirs: { '/work': 100 },
      listings: { '/work': listingFromFiles() },
      gitFiles: () => `${files.join('\0')}\0`,
    });
    const res = await world.service.listWorkspaceFiles({
      cwd: '/work',
      query: 'app',
      includeDirs: false,
      limit: 10,
    });
    if (res.root !== '/work' || res.query !== 'app' || res.truncated) return false;
    if (res.files.map((entry) => entry.relPath).join(',') !== 'app.ts,src/app.ts,x/app/index.ts') {
      return false;
    }
    if (res.files[0]?.fullPath !== '/work/app.ts') return false;
    if (res.files[1]?.mentionPath !== 'src/app.ts') return false;
    if (res.files[2]?.mentionPath !== 'x/app/index.ts') return false;
    if (res.files.some((entry) => entry.kind === 'directory')) return false;

    const withDirs = await world.service.listWorkspaceFiles({
      cwd: '/work',
      query: 'app',
      includeDirs: true,
      limit: 10,
    });
    if (withDirs.files.map((entry) => entry.relPath).join(',') !== 'x/app,app.ts,src/app.ts,x/app/index.ts') {
      return false;
    }
    if (withDirs.files[0]?.kind !== 'directory' || withDirs.files[0]?.mentionPath !== 'x/app/') return false;

    const atQuery = await world.service.listWorkspaceFiles({
      cwd: '/work',
      query: '@app',
      includeDirs: false,
      limit: 10,
    });
    if (atQuery.query !== '@app' || atQuery.files.length !== 3) return false;
    const pathQuery = await world.service.listWorkspaceFiles({
      cwd: '/work',
      query: 'src',
      includeDirs: false,
      limit: 10,
    });
    if (pathQuery.files.map((entry) => entry.relPath).join(',') !== 'src/app.ts,src/widget.ts') return false;
    return true;
  }
  if (id === 'workspace_drilldown') {
    const files = ['app.ts', 'src/app.ts', 'src/util/helper.ts', 'src/widget.ts', 'other/src/x.ts'];
    const world = makeWorld({
      dirs: { '/work': 100 },
      listings: { '/work': [{ name: 'src', kind: 'dir' }] },
      gitFiles: () => `${files.join('\0')}\0`,
    });
    const res = await world.service.listWorkspaceFiles({
      cwd: '/work',
      query: 'src/',
      includeDirs: true,
      limit: 10,
    });
    if (res.query !== 'src/') return false;
    const rels = res.files.map((entry) => entry.relPath);
    if (rels.join(',') !== 'src/util,src/app.ts,src/widget.ts,src/util/helper.ts,other/src,other/src/x.ts') {
      return false;
    }
    if (res.files[0]?.mentionPath !== 'src/util/') return false;
    if (res.files[3]?.mentionPath !== 'src/util/helper.ts') return false;
    return true;
  }
  if (id === 'workspace_extra_roots') {
    const world = makeWorld({
      dirs: { '/work': 100, '/extra': 100 },
      listings: {},
      gitFiles: (cwd) => {
        if (cwd === '/work') return 'main.ts\0';
        if (cwd === '/extra') return 'extra.txt\0sub/extra2.ts\0';
        return null;
      },
    });
    const res = await world.service.listWorkspaceFiles({
      cwd: '/work',
      extraRoots: ['/extra', '/extra', '/missing-dir'],
      query: 'extra',
      includeDirs: false,
      limit: 10,
    });
    if (res.root !== '/work') return false;
    if (res.files.map((entry) => entry.relPath).join(',') !== 'extra.txt,sub/extra2.ts') return false;
    const first = res.files[0];
    if (first?.fullPath !== '/extra/extra.txt' || first.mentionPath !== '/extra/extra.txt') return false;
    if (first.rootLabel !== 'extra' || first.name !== 'extra.txt') return false;
    if (res.files[1]?.rootLabel !== 'extra' || res.files[1]?.mentionPath !== '/extra/sub/extra2.ts') {
      return false;
    }
    return true;
  }
  if (id === 'workspace_limits') {
    const files = ['a.ts', 'b.ts', 'c.ts'];
    const world = makeWorld({
      dirs: { '/work': 100 },
      listings: {
        '/work': [
          { name: 'a.ts', kind: 'file' },
          { name: 'b.ts', kind: 'file' },
          { name: 'c.ts', kind: 'file' },
        ],
      },
      gitFiles: () => `${files.join('\0')}\0`,
    });
    const zero = await world.service.listWorkspaceFiles({ cwd: '/work', limit: 0 });
    if (zero.files.length !== 1 || !zero.truncated) return false;
    const negative = await world.service.listWorkspaceFiles({ cwd: '/work', limit: -5 });
    if (negative.files.length !== 1 || !negative.truncated) return false;
    const two = await world.service.listWorkspaceFiles({ cwd: '/work', limit: 2 });
    if (two.files.length !== 2 || !two.truncated) return false;
    if (two.files[0]?.relPath !== 'a.ts' || two.files[1]?.relPath !== 'b.ts') return false;
    const all = await world.service.listWorkspaceFiles({ cwd: '/work', limit: 99 });
    if (all.files.length !== 3 || all.truncated) return false;
    if (all.files.map((entry) => entry.name).join(',') !== 'a.ts,b.ts,c.ts') return false;
    const nonDir = makeWorld({ dirs: {}, listings: {}, gitFiles: () => '\0' });
    let err: unknown;
    try {
      await nonDir.service.listWorkspaceFiles({ cwd: '/missing' });
    } catch (error) {
      err = error;
    }
    return isBadBody(err);
  }
  if (id === 'workspace_cache_reuse') {
    let clock = 1000;
    const world = makeWorld({
      dirs: { '/work': 100 },
      listings: { '/work': [{ name: 'a.ts', kind: 'file' }] },
      gitFiles: () => 'a.ts\0',
      now: () => clock,
    });
    await world.service.listWorkspaceFiles({ cwd: '/work', query: 'a' });
    if (world.gitCalls.length !== 1) return false;
    clock = 2000;
    await world.service.listWorkspaceFiles({ cwd: '/work', query: 'a' });
    if (world.gitCalls.length !== 1) return false;
    clock = 9000;
    const stale = await world.service.listWorkspaceFiles({ cwd: '/work', query: 'a' });
    if (stale.files.map((entry) => entry.relPath).join(',') !== 'a.ts') return false;
    // After the TTL the stale cached index is still served while refresh runs.
    world.setMtime('/work', 200);
    const after = await world.service.listWorkspaceFiles({ cwd: '/work', query: 'a' });
    if (after.files.length !== 1) return false;
    return world.gitCalls.length >= 1;
  }
  if (id === 'workspace_walk_fallback') {
    const world = makeWorld({
      dirs: {
        '/work': 100,
        '/work/src': 100,
        '/work/.hidden': 100,
        '/work/node_modules': 100,
      },
      files: {
        '/work/root.txt': 100,
        '/work/src/app.ts': 100,
        '/work/.hidden/secret.ts': 100,
        '/work/node_modules/dep.js': 100,
      },
      listings: {
        '/work': [
          { name: 'root.txt', kind: 'file' },
          { name: 'src', kind: 'dir' },
          { name: '.hidden', kind: 'dir' },
          { name: 'node_modules', kind: 'dir' },
        ],
        '/work/src': [{ name: 'app.ts', kind: 'file' }],
        '/work/.hidden': [{ name: 'secret.ts', kind: 'file' }],
        '/work/node_modules': [{ name: 'dep.js', kind: 'file' }],
      },
      gitFail: true,
    });
    const res = await world.service.listWorkspaceFiles({
      cwd: '/work',
      includeDirs: true,
      limit: 50,
    });
    const rels = res.files
      .map((entry) => entry.relPath)
      .sort()
      .join(',');
    if (!rels.includes('root.txt') || !rels.includes('src/app.ts')) return false;
    if (rels.includes('secret.ts') || rels.includes('dep.js')) return false;
    const src = res.files.find((entry) => entry.relPath === 'src');
    if (src === undefined || src.kind !== 'directory' || src.mentionPath !== 'src/') return false;
    if (res.truncated) return false;
    if (world.gitCalls.length !== 1) return false;
    return true;
  }
  return false;
};

export const checkPlatformWorkspaceCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const platformWorkspaceCasesHold = () => lastCase === 'none' || caseHolds;
