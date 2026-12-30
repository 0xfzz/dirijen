/**
 * The three things the dialog asks for: a draft to confirm, the confirmed
 * creation, and the checks of the branch's pull request.
 */

import type { CommandRunner } from './command.ts';
import { confirmationProblem, invalidSubmission } from './confirmation.ts';
import { httpsUrl, repositoryId, selectPullRequest } from './github.ts';
import { PullRequestError, readSessionRepository, type Shell, sessionShell } from './session-repository.ts';
import {
  type ChecksOutcome,
  type CreateOutcome,
  type DraftOutcome,
  isSafeRef,
  PULL_REQUEST_LIMITS,
  type PullRequestSubmission,
  type Unavailable,
} from './shared.ts';

const PUSH_TIMEOUT_MS = 120_000;
const LOG_COMMITS = 20;
const LIST_FIELDS = 'number,url,title,state,isDraft,baseRefName,headRepositoryOwner,statusCheckRollup';

async function guard<T>(run: () => Promise<T>): Promise<T | Unavailable> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof PullRequestError)) throw error;
    return { state: 'unavailable', reason: error.reason, message: error.message };
  }
}

/** One line per commit ahead of the base, when the tracking ref is available. */
async function commitList(shell: Shell, remote: string, base: string): Promise<string> {
  if (!isSafeRef(base)) return '';
  const result = await shell.attempt('git', [
    'log',
    `--max-count=${LOG_COMMITS}`,
    '--format=- %s',
    '--end-of-options',
    `refs/remotes/${remote}/${base}..HEAD`,
  ]);
  return result.code === 0 ? result.stdout.trim().slice(0, PULL_REQUEST_LIMITS.bodyChars) : '';
}

export interface PullRequestService {
  draft(cwd: string): Promise<DraftOutcome>;
  /** Push the confirmed commit and open the pull request. Only an explicit user request calls this. */
  create(cwd: string, submission: PullRequestSubmission): Promise<CreateOutcome>;
  checks(cwd: string): Promise<ChecksOutcome>;
}

export function createPullRequestService(runner: CommandRunner): PullRequestService {
  const creating = new Set<string>();

  const open = async (shell: Shell, submission: PullRequestSubmission): Promise<CreateOutcome> => {
    const invalid = invalidSubmission(submission);
    if (invalid !== undefined) throw new PullRequestError(invalid.reason, invalid.message);
    const source = await readSessionRepository(shell);
    const repository = repositoryId(source.target);
    const problem = confirmationProblem(submission, { ...source, repository });
    if (problem !== undefined) throw new PullRequestError(problem.reason, problem.message);
    // The reviewed commit, never forced.
    await shell.output(
      'git',
      [
        'push',
        '--porcelain',
        '--end-of-options',
        source.remote,
        `${source.headSha}:refs/heads/${source.branch}`,
      ],
      PUSH_TIMEOUT_MS,
    );
    try {
      const stdout = await shell.output('gh', [
        'pr',
        'create',
        `--repo=${repository}`,
        `--base=${submission.base}`,
        `--head=${submission.head}`,
        `--title=${submission.title}`,
        `--body=${submission.body}`,
      ]);
      return { state: 'ok', url: httpsUrl(stdout.split('\n').at(-1)) ?? '' };
    } catch (error) {
      if (!(error instanceof PullRequestError)) throw error;
      const pushed = `The branch was pushed to ${source.remote}, but the pull request was not confirmed.`;
      throw new PullRequestError(error.reason, `${pushed}\n${error.message}`);
    }
  };

  return {
    draft(cwd) {
      return guard(async () => {
        const shell = sessionShell(runner, cwd);
        const source = await readSessionRepository(shell);
        if (source.head === source.defaultBase) {
          throw new PullRequestError(
            'same-branch',
            `This session is on ${source.branch}, the default branch. Switch to a feature branch first.`,
          );
        }
        const title = await shell.output('git', ['log', '--max-count=1', '--format=%s']);
        const status = await shell.output('git', ['status', '--porcelain']);
        return {
          state: 'ok' as const,
          repository: repositoryId(source.target),
          base: source.defaultBase,
          head: source.head,
          headSha: source.headSha,
          title: title.slice(0, PULL_REQUEST_LIMITS.titleChars),
          body: await commitList(shell, source.remote, source.defaultBase),
          remote: source.remote,
          branch: source.branch,
          uncommittedChanges: status !== '',
        };
      });
    },

    create(cwd, submission) {
      return guard(async () => {
        if (creating.has(cwd)) {
          throw new PullRequestError('failed', 'A pull request is already being created here.');
        }
        creating.add(cwd);
        try {
          return await open(sessionShell(runner, cwd), submission);
        } finally {
          creating.delete(cwd);
        }
      });
    },

    checks(cwd) {
      return guard(async () => {
        const shell = sessionShell(runner, cwd);
        const source = await readSessionRepository(shell);
        const list = await shell.json('gh', [
          'pr',
          'list',
          `--repo=${repositoryId(source.target)}`,
          `--head=${source.branch}`,
          '--state=all',
          '--limit=20',
          `--json=${LIST_FIELDS}`,
        ]);
        return { state: 'ok' as const, pullRequest: selectPullRequest(list, source.headOwner) };
      });
    },
  };
}
