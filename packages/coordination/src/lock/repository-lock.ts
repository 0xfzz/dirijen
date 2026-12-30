/**
 * One lock per git repository, at `<common git dir>/dirijen.lock`, held around
 * worktree mutations by every Dirijen process that touches the repository.
 */
import {
  defaultGitRunner,
  type GitRunner,
  isProcessAlive,
  sleep as platformSleep,
  processStartId,
  randomHex,
  resolveFrom,
} from '@dirijen/platform';
import { nodeFileSystem } from '@dirijen/platform/fs';
import type { CoordinationFsPort } from '../io-ports.ts';
import { CoordError } from '../types.ts';
import { createKeyedMutex } from './keyed-mutex.ts';
import {
  abandonTakeover,
  advanceLock,
  type LockContender,
  type LockFiles,
  type LockOwner,
  type LockStep,
  releaseLock,
} from './lock-protocol.ts';

export const REPOSITORY_LOCK_NAME = 'dirijen.lock';
/** Long enough for a holder that is running commit hooks. */
export const DEFAULT_REPOSITORY_LOCK_WAIT_MS = 10 * 60_000;
const FIRST_POLL_MS = 10;
const MAX_POLL_MS = 250;

export const nodeLockFiles: LockFiles = {
  createExclusive: (path, content) => nodeFileSystem.createExclusive(path, content),
  read: (path) =>
    nodeFileSystem.read(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }),
  replace: (path, content) => nodeFileSystem.write(path, content),
  remove: (path) => nodeFileSystem.remove(path),
};

/**
 * Lock files over an injected coordination filesystem. Without its optional
 * exclusive create the check is not atomic, as for the host lock.
 */
export function lockFilesFrom(fs: CoordinationFsPort): LockFiles {
  return {
    createExclusive: async (path, content) => {
      if (fs.createExclusiveSync !== undefined) return fs.createExclusiveSync(path, content);
      if (fs.existsSync(path)) return false;
      fs.writeFileSync(path, content, { mode: 0o600 });
      return true;
    },
    read: async (path) => (fs.existsSync(path) ? fs.readFileSync(path) : null),
    replace: async (path, content) => {
      if (fs.writeAtomic !== undefined) fs.writeAtomic(path, content);
      else fs.writeFileSync(path, content, { mode: 0o600 });
    },
    remove: async (path) => fs.rmSync(path, { force: true }),
  };
}

export interface LockWaitOptions {
  readonly waitMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<unknown>;
  readonly files?: LockFiles;
  readonly pid?: number;
  readonly startIdOf?: (pid: number) => string | undefined;
  readonly isAlive?: (owner: LockOwner) => boolean;
}

function contenderFor(path: string, options: LockWaitOptions): LockContender {
  const pid = options.pid ?? process.pid;
  const startId = (options.startIdOf ?? processStartId)(pid);
  return {
    path,
    owner: { pid, token: randomHex(16), ...(startId !== undefined ? { startId } : {}) },
    files: options.files ?? nodeLockFiles,
    isAlive: options.isAlive ?? ((owner) => isProcessAlive(owner.pid, { startId: owner.startId })),
  };
}

function lockedError(path: string, blocker: LockOwner | null | undefined): CoordError {
  return new CoordError(
    'WORKTREE_UNAVAILABLE',
    blocker === null || blocker === undefined
      ? `repository lock '${path}' is unreadable; delete it if no Dirijen process is using the repository.`
      : `repository is locked by process ${blocker.pid} ('${path}').`,
  );
}

async function acquire(contender: LockContender, options: LockWaitOptions): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? platformSleep;
  const deadline = now() + (options.waitMs ?? DEFAULT_REPOSITORY_LOCK_WAIT_MS);
  let step: LockStep = { phase: 'create' };
  let delay = FIRST_POLL_MS;
  try {
    while (step.phase !== 'held') {
      const { next, wait, blocker } = await advanceLock(contender, step);
      step = next;
      if (!wait) continue;
      if (now() >= deadline) throw lockedError(contender.path, blocker);
      await sleep(delay);
      delay = Math.min(delay * 2, MAX_POLL_MS);
    }
  } catch (error) {
    await abandonTakeover(contender, step).catch(() => undefined);
    throw error;
  }
}

/** Run `fn` while holding the lock file at `path`. */
export async function withLockFile<T>(
  path: string,
  fn: () => Promise<T>,
  options: LockWaitOptions = {},
): Promise<T> {
  const contender = contenderFor(path, options);
  await acquire(contender, options);
  try {
    return await fn();
  } finally {
    await releaseLock(contender);
  }
}

export type RepositoryLock = <T>(cwd: string, fn: () => Promise<T>) => Promise<T>;

/** In-process callers queue on a mutex; other processes are held off by the file. */
export function createRepositoryLock(
  options: LockWaitOptions & { readonly git?: GitRunner } = {},
): RepositoryLock {
  const git = options.git ?? defaultGitRunner;
  const queue = createKeyedMutex();

  return async (cwd, fn) => {
    const result = await git.exec(cwd, ['rev-parse', '--git-common-dir']);
    if (!result.ok) throw new CoordError('WORKTREE_UNAVAILABLE', result.message);
    const commonDir = result.stdout.trim();
    // Outside a repository there is no shared state to guard.
    if (result.exitCode !== 0 || commonDir === '') return queue(cwd, fn);
    const path = resolveFrom(cwd, `${commonDir}/${REPOSITORY_LOCK_NAME}`);
    return queue(path, () => withLockFile(path, fn, options));
  };
}
