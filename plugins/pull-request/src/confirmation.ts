/**
 * The gate before anything leaves the host: the submission must be well formed
 * and must still match the branch it was reviewed against.
 */

import { isSafeRef, PULL_REQUEST_LIMITS, type PullRequestSubmission } from './shared.ts';

export interface SubmissionProblem {
  readonly reason: 'invalid' | 'changed' | 'same-branch';
  readonly message: string;
}

/** What the branch looks like now, read again at creation time. */
export interface CurrentSource {
  readonly repository: string;
  readonly head: string;
  readonly headSha: string;
}

export function invalidSubmission(submission: PullRequestSubmission): SubmissionProblem | undefined {
  const { base, title, body } = submission;
  const invalid = (message: string): SubmissionProblem => ({ reason: 'invalid', message });
  if (!isSafeRef(base)) return invalid('The base branch name is not valid.');
  if (title.trim() === '' || title.length > PULL_REQUEST_LIMITS.titleChars || /[\r\n\0]/.test(title)) {
    return invalid(`The title must be one line of at most ${PULL_REQUEST_LIMITS.titleChars} characters.`);
  }
  if (body.length > PULL_REQUEST_LIMITS.bodyChars || body.includes('\0')) {
    return invalid(`The description must be at most ${PULL_REQUEST_LIMITS.bodyChars} characters.`);
  }
  return undefined;
}

export function confirmationProblem(
  submission: PullRequestSubmission,
  current: CurrentSource,
): SubmissionProblem | undefined {
  if (
    submission.repository !== current.repository ||
    submission.head !== current.head ||
    submission.headSha !== current.headSha
  ) {
    return {
      reason: 'changed',
      message: 'The branch or repository changed since you reviewed this. Check the details again.',
    };
  }
  if (submission.base === current.head) {
    return { reason: 'same-branch', message: 'Base and head are the same branch.' };
  }
  return undefined;
}
