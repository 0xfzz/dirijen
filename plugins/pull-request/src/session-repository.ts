/**
 * Reads what a session's worktree would open a pull request from: branch,
 * commit, push remote, and the GitHub repository behind it.
 */

import type { Command, CommandResult, CommandRunner } from './command.ts';
import {
  decodeRepository,
  parseRemoteUrl,
  type RepositoryRef,
  redactCredentials,
  repositoryId,
  repositoryRef,
} from './github.ts';
import { isSafeRef, type UnavailableReason } from './shared.ts';

const READ_TIMEOUT_MS = 30_000;
const MESSAGE_CHARS = 600;

export class PullRequestError extends Error {
  readonly reason: UnavailableReason;

  constructor(reason: UnavailableReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

const MISSING: Readonly<Record<Command, () => PullRequestError>> = {
  gh: () => new PullRequestError('gh-missing', 'The GitHub CLI (gh) is not installed on the Dirijen host.'),
  git: () =>
    new PullRequestError('failed', 'git did not start: check it is installed and the session folder exists.'),
};

export interface Shell {
  /** Run and return the result whatever the exit code; throws if it could not run. */
  attempt(
    command: Command,
    args: readonly string[],
    timeoutMs?: number,
  ): Promise<CommandResult & { kind: 'exit' }>;
  /** Run and return trimmed stdout; a non-zero exit is a failure carrying stderr. */
  output(command: Command, args: readonly string[], timeoutMs?: number): Promise<string>;
  json(command: Command, args: readonly string[]): Promise<unknown>;
}

export function sessionShell(runner: CommandRunner, cwd: string): Shell {
  const attempt: Shell['attempt'] = async (command, args, timeoutMs = READ_TIMEOUT_MS) => {
    // A repository's fsmonitor setting would run an arbitrary program on read commands.
    const argv = command === 'git' ? ['-c', 'core.fsmonitor=false', ...args] : args;
    const result = await runner.run(command, argv, cwd, timeoutMs);
    if (result.kind === 'missing') throw MISSING[command]();
    if (result.kind === 'failed') throw new PullRequestError('failed', result.message);
    return result;
  };
  const output: Shell['output'] = async (command, args, timeoutMs) => {
    const result = await attempt(command, args, timeoutMs);
    if (result.code !== 0) {
      const detail = redactCredentials(result.stderr.trim()).slice(0, MESSAGE_CHARS);
      throw new PullRequestError('failed', detail || `${command} exited with code ${result.code}`);
    }
    return result.stdout.trim();
  };
  return {
    attempt,
    output,
    async json(command, args) {
      const stdout = await output(command, args);
      try {
        return JSON.parse(stdout) as unknown;
      } catch {
        throw new PullRequestError('failed', `${command} returned output that is not JSON`);
      }
    },
  };
}

export interface SessionRepository {
  readonly branch: string;
  readonly headSha: string;
  readonly remote: string;
  /** Repository that receives the pull request (the parent, for a fork). */
  readonly target: RepositoryRef;
  readonly defaultBase: string;
  /** Branch, or `owner:branch` when the push remote is a fork. */
  readonly head: string;
  readonly headOwner: string;
}

async function configValue(shell: Shell, key: string): Promise<string> {
  const result = await shell.attempt('git', ['config', '--get', key]);
  return result.code === 0 ? result.stdout.trim() : '';
}

async function currentBranch(shell: Shell): Promise<string> {
  const inside = await shell.attempt('git', ['rev-parse', '--is-inside-work-tree']);
  if (inside.code !== 0) {
    throw new PullRequestError('not-a-repository', 'This session is not inside a git repository.');
  }
  const head = await shell.attempt('git', ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = head.stdout.trim();
  if (head.code !== 0 || !isSafeRef(branch)) {
    throw new PullRequestError('detached-head', 'Check out a branch: a pull request needs one.');
  }
  return branch;
}

async function pushRemote(
  shell: Shell,
  branch: string,
): Promise<{ remote: string; repository: RepositoryRef }> {
  const tracked = await configValue(shell, `branch.${branch}.remote`);
  const remote =
    (await configValue(shell, `branch.${branch}.pushRemote`)) ||
    (await configValue(shell, 'remote.pushDefault')) ||
    // `.` means the branch tracks a local one, which is nowhere to push.
    (tracked === '.' ? '' : tracked) ||
    'origin';
  let url = '';
  if (isSafeRef(remote)) {
    url = await configValue(shell, `remote.${remote}.pushurl`);
    if (url === '') {
      const result = await shell.attempt('git', ['remote', 'get-url', '--end-of-options', remote]);
      url = result.code === 0 ? result.stdout.trim() : '';
    }
  }
  const repository = parseRemoteUrl(url);
  if (repository === undefined) {
    throw new PullRequestError('unsupported-remote', 'No remote points at a GitHub repository.');
  }
  return { remote, repository };
}

async function requireSignIn(shell: Shell, host: string): Promise<void> {
  const status = await shell.attempt('gh', ['auth', 'status', `--hostname=${host}`]);
  if (status.code !== 0) {
    throw new PullRequestError(
      'gh-signed-out',
      `gh is not signed in to ${host}. Run \`gh auth login --hostname ${host}\` on the Dirijen host.`,
    );
  }
}

async function viewRepository(shell: Shell, ref: RepositoryRef) {
  const info = decodeRepository(
    await shell.json('gh', ['repo', 'view', repositoryId(ref), '--json=defaultBranchRef,isFork,parent']),
  );
  if (info === undefined) throw new PullRequestError('failed', 'gh did not describe the repository.');
  return info;
}

export async function readSessionRepository(shell: Shell): Promise<SessionRepository> {
  const branch = await currentBranch(shell);
  const headSha = await shell.output('git', ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}']);
  const { remote, repository } = await pushRemote(shell, branch);
  await requireSignIn(shell, repository.host);

  let target = repository;
  let info = await viewRepository(shell, repository);
  if (info.parent !== undefined) {
    const parent = repositoryRef(repository.host, info.parent.owner, info.parent.name);
    if (parent !== undefined) {
      target = parent;
      info = await viewRepository(shell, parent);
    }
  }
  const forked = repositoryId(target) !== repositoryId(repository);
  return {
    branch,
    headSha,
    remote,
    target,
    defaultBase: info.defaultBranch,
    head: forked ? `${repository.owner}:${branch}` : branch,
    headOwner: repository.owner,
  };
}
