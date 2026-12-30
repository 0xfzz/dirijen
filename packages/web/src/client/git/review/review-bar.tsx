/**
 * The pending review of a session: a bar that counts drafts and a dialog that
 * lists them, shows which went stale, and sends them to the agent as one batch.
 */

import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Overridable,
  Textarea,
  useToast,
} from '@dirijen/web-sdk/ui';
import { ChatText, PaperPlaneRight } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { newClientRequestId } from '../../composer/use-composer-submit.ts';
import { useGitApi, useSessionApi } from '../../hooks/app-context.tsx';
import type { DraftReviewComment, PlacedComment } from './anchor.ts';
import { CommentCard } from './comment-card.tsx';
import { reviewDraftStore } from './draft-store.ts';
import { resolveDrafts, sendReview } from './send-review.ts';
import { useReviewDrafts } from './use-review-drafts.ts';

const NOTE_LIMIT = 4000;

/** Show drafts at their recorded lines until the current diff has been checked. */
function unchecked(drafts: readonly DraftReviewComment[]): PlacedComment[] {
  return drafts.map((comment) => ({
    comment,
    location: { state: 'unchecked', startLine: comment.startLine, endLine: comment.endLine },
  }));
}

function useCheckedDrafts(sessionId: string, drafts: readonly DraftReviewComment[]) {
  const api = useGitApi();
  const [checked, setChecked] = useState<readonly PlacedComment[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    resolveDrafts(api, sessionId, drafts).then(
      (next) => {
        if (!cancelled) setChecked(next);
      },
      (cause: unknown) => {
        if (!cancelled) setError(describeError(cause, 'Unable to check comments against the diff'));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, drafts, sessionId]);
  const byId = new Map(checked.map((placed) => [placed.comment.id, placed.location]));
  const placed = unchecked(drafts).map((item) => ({
    ...item,
    location: byId.get(item.comment.id) ?? item.location,
  }));
  return { placed, error };
}

function ReviewDialog({ sessionId, onClose }: { readonly sessionId: string; readonly onClose: () => void }) {
  const gitApi = useGitApi();
  const sessionApi = useSessionApi();
  const toast = useToast();
  const store = reviewDraftStore();
  const drafts = useReviewDrafts(sessionId, store);
  const { placed, error: checkError } = useCheckedDrafts(sessionId, drafts);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const error = sendError ?? checkError;

  const send = async (): Promise<void> => {
    setSending(true);
    setSendError(null);
    try {
      const { queued } = await sendReview({
        api: {
          gitPatch: (id, options) => gitApi.gitPatch(id, options),
          prompt: (id, body) => sessionApi.prompt(id, body),
        },
        store,
        sessionId,
        note,
        clientRequestId: newClientRequestId(),
      });
      toast.push(queued ? 'Review queued behind the current turn.' : 'Review sent to the agent.', 'info');
      onClose();
    } catch (cause: unknown) {
      setSendError(describeError(cause, 'Unable to send the review'));
    } finally {
      setSending(false);
    }
  };

  // Closing mid-send would offer the same drafts for sending again.
  return (
    <Dialog open dismissible={!sending} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogHeader>
        <DialogTitle>Review comments ({drafts.length})</DialogTitle>
        <DialogClose disabled={sending} />
      </DialogHeader>
      <DialogBody className="gap-2">
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {placed.map((item) => (
          <CommentCard
            key={item.comment.id}
            placed={item}
            showPath
            onSave={(body) => store.setBody(sessionId, item.comment.id, body)}
            onRemove={() => store.remove(sessionId, [item.comment.id])}
          />
        ))}
        <Field label="Message to the agent (optional)">
          <Textarea
            rows={2}
            maxLength={NOTE_LIMIT}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={onClose}>
          Keep drafting
        </Button>
        <Button
          type="button"
          size="sm"
          data-ui="review-send"
          loading={sending}
          disabled={drafts.length === 0}
          onClick={() => void send()}
        >
          <PaperPlaneRight size={13} aria-hidden="true" />
          <span>Send to agent</span>
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

function ReviewBarContent({ sessionId }: { readonly sessionId: string }) {
  const drafts = useReviewDrafts(sessionId);
  const [open, setOpen] = useState(false);
  const empty = drafts.length === 0;
  // Otherwise the dialog would reappear with the next draft.
  useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);
  if (empty) return null;
  return (
    <div
      data-ui="review-bar"
      className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card px-3 py-1.5"
    >
      <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
        <ChatText size={13} aria-hidden="true" />
        <span className="truncate">
          {drafts.length === 1 ? '1 draft review comment' : `${drafts.length} draft review comments`}
        </span>
      </span>
      <Button type="button" size="xs" data-ui="review-open" onClick={() => setOpen(true)}>
        Review and send
      </Button>
      {open ? <ReviewDialog sessionId={sessionId} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

export function ReviewBar({ sessionId }: { readonly sessionId: string }) {
  return (
    <Overridable
      id="git.review.bar"
      props={{ sessionId }}
      fallback={() => <ReviewBarContent key={sessionId} sessionId={sessionId} />}
    />
  );
}
