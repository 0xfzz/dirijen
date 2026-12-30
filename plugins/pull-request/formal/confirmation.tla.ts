/**
 * DIRECT — exercises `plugins/pull-request/src/confirmation.ts`
 * (`invalidSubmission`, `confirmationProblem`), the checks `service.ts` runs
 * before `git push` and `gh pr create`.
 *
 * State: the branch head and push repository, which may change at any time; what
 * the user reviewed; whether anything was ever sent that did not match it.
 * Bounds: two commits, two repositories, three base names, three titles.
 * Properties: nothing is sent without a review, and only the reviewed commit
 * to the reviewed repository, with a safe base that is not the head and a
 * one-line non-empty title.
 * Exclusions: the git/gh processes, the ordering of the calls in `service.ts`
 * (covered by `test/pull-request.test.ts`), description size, ref syntax beyond
 * the listed names (covered by a fast-check property there).
 */
import { confirmationProblem, invalidSubmission } from '../src/confirmation.ts';

type Sha = 'aaa' | 'bbb';
type Repository = 'host/o/r' | 'host/o/other';
type Base = 'main' | 'topic' | '-x';
type Title = 'ok' | '' | 'a\nb';

let headSha: Sha = 'aaa';
let repository: Repository = 'host/o/r';
let reviewedSha: Sha | '' = '';
let reviewedRepository: Repository = 'host/o/r';
let reviewedBase: Base = 'main';
let reviewedTitle: Title = 'ok';
let sentUnreviewed = false;

export function commit(): void {
  headSha = headSha === 'aaa' ? 'bbb' : 'aaa';
}

export function repoint(next: Repository): void {
  repository = next;
}

export function review(base: Base, title: Title): void {
  reviewedSha = headSha;
  reviewedRepository = repository;
  reviewedBase = base;
  reviewedTitle = title;
}

export function create(): void {
  if (reviewedSha === '') return;
  const submission = {
    repository: reviewedRepository,
    base: reviewedBase,
    head: 'topic',
    headSha: reviewedSha,
    title: reviewedTitle,
    body: '',
  };
  if (invalidSubmission(submission) !== undefined) return;
  if (confirmationProblem(submission, { repository, head: 'topic', headSha }) !== undefined) return;
  // Past the gate: `service.ts` now pushes `headSha` to `repository`.
  if (
    headSha !== reviewedSha ||
    repository !== reviewedRepository ||
    reviewedBase !== 'main' ||
    reviewedTitle !== 'ok'
  ) {
    sentUnreviewed = true;
  }
}

export function onlyTheReviewedRequestIsSent(): boolean {
  return !sentUnreviewed;
}
