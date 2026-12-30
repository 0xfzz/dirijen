/**
 * Check drafts against the current working-tree diff and send them to the agent
 * as one `review` prompt reference.
 */

import { buildReviewReference, parseReviewBatch, type ReviewComment } from '@dirijen/web-sdk';
import type { GitApi, SessionApi } from '@dirijen/web-sdk/client';
import { parseGitPatches } from '../patch-parser.ts';
import { type DraftReviewComment, type PlacedComment, resolveAnchor } from './anchor.ts';
import type { ReviewDraftStore } from './draft-store.ts';

const DEFAULT_REVIEW_PROMPT = 'Please address the review comments on your changes.';
/** Matches the patch route's per-request path cap. */
const PATHS_PER_REQUEST = 40;

async function workingTreeDiffs(api: Pick<GitApi, 'gitPatch'>, sessionId: string, paths: readonly string[]) {
  const diffs = new Map<string, Parameters<typeof resolveAnchor>[1]>();
  for (let from = 0; from < paths.length; from += PATHS_PER_REQUEST) {
    const res = await api.gitPatch(sessionId, {
      mode: 'uncommitted',
      paths: paths.slice(from, from + PATHS_PER_REQUEST),
    });
    if (res.state === 'error') throw new Error(res.message);
    for (const fragment of res.fragments) {
      const patch = fragment.patch === undefined ? undefined : parseGitPatches(fragment.patch)[0];
      // `empty` means the file has no changes left; other failures prove nothing.
      diffs.set(fragment.path, { patch, complete: fragment.state === 'ok' || fragment.state === 'empty' });
    }
  }
  return diffs;
}

/** Where every draft stands right now, across all commented files. */
export async function resolveDrafts(
  api: Pick<GitApi, 'gitPatch'>,
  sessionId: string,
  drafts: readonly DraftReviewComment[],
): Promise<PlacedComment[]> {
  const paths = [...new Set(drafts.filter((d) => d.commit === undefined).map((d) => d.path))];
  const diffs = await workingTreeDiffs(api, sessionId, paths);
  return drafts.map((comment) => ({
    comment,
    location: resolveAnchor(comment, diffs.get(comment.path) ?? { patch: undefined, complete: false }),
  }));
}

/** The comment as the agent should see it: at its current lines, flagged when stale. */
function toReviewComment({ comment, location }: PlacedComment): ReviewComment {
  const { anchor: _anchor, createdAt: _createdAt, ...wire } = comment;
  return {
    ...wire,
    startLine: location.startLine,
    endLine: location.endLine,
    ...(location.state === 'stale' ? { stale: true } : {}),
  };
}

export interface SendReviewRequest {
  readonly api: Pick<GitApi, 'gitPatch'> & Pick<SessionApi, 'prompt'>;
  readonly store: ReviewDraftStore;
  readonly sessionId: string;
  /** Optional message placed above the comments. */
  readonly note: string;
  readonly clientRequestId: string;
}

/**
 * Send every draft of the session in one batch. Drafts are removed only after
 * the host accepts the prompt, so a failure loses nothing.
 */
export async function sendReview(request: SendReviewRequest): Promise<{ readonly queued: boolean }> {
  const { api, store, sessionId, note, clientRequestId } = request;
  const drafts = store.read(sessionId);
  const comments = (await resolveDrafts(api, sessionId, drafts)).map(toReviewComment);
  const reference = buildReviewReference(comments);
  if (reference === null) throw new Error('There are no review comments to send.');
  if (parseReviewBatch({ comments }).omitted > 0) {
    throw new Error('These comments are too large to send at once. Remove or shorten some.');
  }
  const accepted = await api.prompt(sessionId, {
    text: note.trim() || DEFAULT_REVIEW_PROMPT,
    references: [reference],
    onBusy: 'queue',
    clientRequestId,
  });
  store.remove(
    sessionId,
    drafts.map((draft) => draft.id),
  );
  return { queued: accepted.queued === true };
}
