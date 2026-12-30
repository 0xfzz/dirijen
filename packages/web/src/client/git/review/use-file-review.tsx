/**
 * Review comments of one file's diff: composing from the line selection and
 * rendering each draft under the line it is anchored to.
 */

import { normalizeReviewBody, REVIEW_LIMITS } from '@dirijen/web-sdk';
import { useToast } from '@dirijen/web-sdk/ui';
import { type ReactNode, useMemo, useState } from 'react';
import { newClientRequestId } from '../../composer/use-composer-submit.ts';
import type { GitDiffRow, ParsedPatchFile } from '../patch-parser.ts';
import {
  type CapturedSelection,
  captureSelection,
  type DraftReviewComment,
  type PlacedComment,
  patchDigest,
  placeComments,
} from './anchor.ts';
import { CommentCard } from './comment-card.tsx';
import { CommentEditor } from './comment-editor.tsx';
import { reviewDraftStore } from './draft-store.ts';
import { useReviewDrafts } from './use-review-drafts.ts';

const COMPOSING_ID = 'composing';

export interface FileReviewInput {
  readonly sessionId: string;
  readonly path: string;
  /** Set when a commit's diff is shown. */
  readonly commit: string | undefined;
  readonly patch: ParsedPatchFile | undefined;
  /** False when `patch` is missing or truncated. */
  readonly complete: boolean;
  readonly visibleRows: readonly GitDiffRow[];
}

export interface FileReview {
  /** Open an editor on the selected rows; `false` when they cannot be commented. */
  readonly start: (selected: ReadonlySet<string>) => boolean;
  readonly renderAfterRow: (rowKey: string) => ReactNode;
  /** Comments with no row on screen, stale ones included. */
  readonly unplaced: ReactNode;
}

interface Composing {
  readonly captured: CapturedSelection;
  readonly digest: string;
  readonly body: string;
}

function draftFrom(
  composing: Composing,
  input: Pick<FileReviewInput, 'path' | 'commit'>,
  id: string,
): DraftReviewComment {
  const { before, after, ...target } = composing.captured;
  return {
    ...target,
    id,
    path: input.path,
    ...(input.commit === undefined ? {} : { commit: input.commit }),
    body: normalizeReviewBody(composing.body),
    anchor: { before, after, digest: composing.digest },
    createdAt: Date.now(),
  };
}

export function useFileReview(input: FileReviewInput): FileReview {
  const { sessionId, path, commit, patch, complete, visibleRows } = input;
  const toast = useToast();
  const store = reviewDraftStore();
  const drafts = useReviewDrafts(sessionId, store);
  const [composing, setComposing] = useState<Composing | null>(null);

  const placement = useMemo(() => {
    const own = drafts.filter((draft) => draft.path === path && draft.commit === commit);
    // The unsaved comment follows the diff like a saved one, so a refresh cannot drop it.
    const pending = composing === null ? [] : [draftFrom(composing, { path, commit }, COMPOSING_ID)];
    return placeComments([...own, ...pending], { patch, complete }, visibleRows);
  }, [commit, complete, composing, drafts, patch, path, visibleRows]);

  const save = (): void => {
    if (composing === null) return;
    // `crypto.randomUUID` needs a secure context; this id helper does not.
    const added = store.add(sessionId, draftFrom(composing, { path, commit }, newClientRequestId()));
    if (!added) {
      toast.push(
        `A review holds at most ${REVIEW_LIMITS.comments} comments. Send or remove some.`,
        'warning',
      );
      return;
    }
    setComposing(null);
  };

  const renderComment = (placed: PlacedComment, showPath: boolean): ReactNode =>
    placed.comment.id === COMPOSING_ID ? (
      <CommentEditor
        key={COMPOSING_ID}
        label={`Comment on ${path}`}
        value={composing?.body ?? ''}
        submitLabel="Add comment"
        onChange={(body) => setComposing((current) => (current === null ? null : { ...current, body }))}
        onSubmit={save}
        onCancel={() => setComposing(null)}
      />
    ) : (
      <CommentCard
        key={placed.comment.id}
        placed={placed}
        showPath={showPath}
        onSave={(body) => store.setBody(sessionId, placed.comment.id, body)}
        onRemove={() => store.remove(sessionId, [placed.comment.id])}
      />
    );

  return {
    start(selected) {
      const captured = captureSelection(visibleRows, selected);
      if (captured === null) return false;
      setComposing({ captured, digest: patchDigest(patch), body: '' });
      return true;
    },
    renderAfterRow(rowKey) {
      const placed = placement.byRowKey.get(rowKey);
      if (placed === undefined) return null;
      return (
        <div className="space-y-2 border-y border-border-subtle bg-muted/25 p-2 whitespace-normal">
          {placed.map((item) => renderComment(item, false))}
        </div>
      );
    },
    unplaced:
      placement.unplaced.length === 0 ? null : (
        <section
          data-ui="review-unplaced"
          aria-label="Comments not on a shown line"
          className="mb-3 space-y-2"
        >
          {placement.unplaced.map((item) => renderComment(item, true))}
        </section>
      ),
  };
}
