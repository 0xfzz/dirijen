/**
 * The state of the checkout before an integration, and the way back to it.
 *
 * Restoring is only safe because of what was checked first: nothing was staged,
 * and no file the integration touches had local edits.
 */
import { CommitRejectedError } from '../errors/index.ts';
import { gitMessage, nulList, type WorkspaceGit } from './git.ts';

const RESTORE_ATTEMPTS = 20;
const RESTORE_RETRY_MS = 100;

export interface Checkpoint {
  readonly cwd: string;
  readonly head: string;
  /** Every path the integration may write. */
  readonly changed: readonly string[];
}

export async function readHead(git: WorkspaceGit, cwd: string): Promise<string> {
  return (await git(cwd, ['rev-parse', 'HEAD'])).stdout.trim();
}

/** Paths touched anywhere in `base..branch` or by its merge into HEAD. */
export async function changedPaths(
  git: WorkspaceGit,
  cwd: string,
  base: string,
  branch: string,
): Promise<string[]> {
  const net = await git(cwd, ['diff', '--name-only', '--no-renames', '-z', `HEAD...${branch}`]);
  const history = await git(cwd, [
    'log',
    '--name-only',
    '--no-renames',
    '--format=',
    '-z',
    `${base}..${branch}`,
  ]);
  if (net.exitCode !== 0 || history.exitCode !== 0) {
    throw new CommitRejectedError('commit_failed', `could not list the changes of '${branch}'`);
  }
  return [...new Set([...nulList(net.stdout), ...nulList(history.stdout).map((path) => path.trim())])].filter(
    (path) => path !== '',
  );
}

/** Why the checkout cannot take this integration without risking local work, if it cannot. */
export async function blockingLocalChanges(
  git: WorkspaceGit,
  checkpoint: Checkpoint,
): Promise<string | null> {
  const staged = await git(checkpoint.cwd, ['diff', '--cached', '--name-only', '-z', 'HEAD']);
  if (nulList(staged.stdout).length > 0) {
    return 'the root checkout has staged changes; commit or unstage them first';
  }
  const unstaged = await git(checkpoint.cwd, ['diff', '--name-only', '-z']);
  const overlap = nulList(unstaged.stdout).filter((path) => checkpoint.changed.includes(path));
  return overlap.length === 0
    ? null
    : `local changes in the root checkout would be overwritten: ${overlap.join(', ')}`;
}

/** Unstage what a hook staged outside the integration, and drop its edits inside it. */
async function clearHookEdits(git: WorkspaceGit, checkpoint: Checkpoint): Promise<void> {
  const staged = await git(checkpoint.cwd, ['diff', '--cached', '--name-only', '-z', checkpoint.head]);
  const outside = nulList(staged.stdout).filter((path) => !checkpoint.changed.includes(path));
  if (outside.length > 0) {
    await git(checkpoint.cwd, ['--literal-pathspecs', 'reset', '-q', checkpoint.head, '--', ...outside]);
  }
  const unstaged = await git(checkpoint.cwd, ['diff', '--name-only', '--diff-filter=MD', '-z']);
  // `checkout` refuses a list containing a conflicted path; `reset --merge` handles those.
  const conflicted = await git(checkpoint.cwd, ['diff', '--name-only', '--diff-filter=U', '-z']);
  const unmerged = new Set(nulList(conflicted.stdout));
  const inside = nulList(unstaged.stdout).filter(
    (path) => checkpoint.changed.includes(path) && !unmerged.has(path),
  );
  if (inside.length > 0) {
    await git(checkpoint.cwd, ['--literal-pathspecs', 'checkout', '-q', '--', ...inside]);
  }
}

/**
 * Return to the checkpoint. `expectedHead` is where the integration left HEAD; if
 * it has moved since, somebody else committed and HEAD is not ours to move.
 */
export async function restoreCheckpoint(
  git: WorkspaceGit,
  checkpoint: Checkpoint,
  expectedHead: string,
  sleep: (ms: number) => Promise<unknown>,
): Promise<void> {
  const fail = (detail: string): never => {
    throw new CommitRejectedError(
      'rollback_failed',
      `the root checkout '${checkpoint.cwd}' is partially integrated: ${detail}.`,
      `Inspect it, then \`git reset --merge ${checkpoint.head}\`.`,
    );
  };
  if ((await readHead(git, checkpoint.cwd)) !== expectedHead) fail('HEAD moved during the integration');
  let detail = '';
  // A killed commit can hold the index lock for a moment after it is reported.
  for (let attempt = 0; attempt < RESTORE_ATTEMPTS; attempt += 1) {
    await clearHookEdits(git, checkpoint);
    const reset = await git(checkpoint.cwd, ['reset', '-q', '--merge', checkpoint.head]);
    if (reset.exitCode === 0) return;
    detail = gitMessage(reset);
    await sleep(RESTORE_RETRY_MS);
  }
  fail(detail);
}
