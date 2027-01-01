import { formatReviewLines, normalizeReviewBody } from '@dirijen/web-sdk';
import { Badge, defineSurface, IconButton } from '@dirijen/web-sdk/ui';
import { PencilSimple, Trash } from '@phosphor-icons/react';
import { useState } from 'react';
import type { AnchorState, PlacedComment } from './anchor.ts';
import { CommentEditor } from './comment-editor.tsx';

const STATE_BADGES: Readonly<
  Record<AnchorState, { readonly label: string; readonly variant: 'warning' | 'secondary' } | null>
> = {
  anchored: null,
  moved: { label: 'Moved', variant: 'secondary' },
  stale: { label: 'Stale', variant: 'warning' },
  unchecked: { label: 'Not checked', variant: 'secondary' },
};

export const CommentCard = defineSurface('git.reviewComment', CommentCardView);

/** One draft comment: its target, where it stands, and edit/remove controls. */
function CommentCardView({
  placed,
  showPath = false,
  onSave,
  onRemove,
}: {
  readonly placed: PlacedComment;
  /** Show the file path and quoted rows, for comments not attached to a diff line. */
  readonly showPath?: boolean;
  readonly onSave: (body: string) => void;
  readonly onRemove: () => void;
}) {
  const { comment, location } = placed;
  const [draft, setDraft] = useState<string | null>(null);
  const badge = STATE_BADGES[location.state];
  const lines = `${comment.side === 'old' ? 'Old line' : 'Line'} ${formatReviewLines(location)}`;
  return (
    <div
      data-ui="review-comment"
      data-state={location.state}
      className="space-y-1.5 rounded-md border border-border bg-card p-2.5 text-card-foreground"
    >
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate type-identifier text-muted-foreground" title={comment.path}>
          {showPath ? `${comment.path} · ${lines}` : lines}
          {comment.commit === undefined ? '' : ` · commit ${comment.commit.slice(0, 7)}`}
        </span>
        {badge === null ? null : (
          <Badge variant={badge.variant} size="sm" className="shrink-0">
            {badge.label}
          </Badge>
        )}
        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label="Edit comment"
          onClick={() => setDraft(comment.body)}
        >
          <PencilSimple size={13} aria-hidden="true" />
        </IconButton>
        <IconButton type="button" variant="ghost" size="icon-sm" label="Remove comment" onClick={onRemove}>
          <Trash size={13} aria-hidden="true" />
        </IconButton>
      </div>
      {showPath && comment.quote.length > 0 ? (
        <pre className="m-0 max-h-32 overflow-auto rounded-sm bg-code p-2 type-code text-foreground">
          {comment.quote.map((row) => `${row.marker}${row.text}`).join('\n')}
        </pre>
      ) : null}
      {draft === null ? (
        <p className="m-0 whitespace-pre-wrap break-words type-body-secondary text-foreground">
          {comment.body}
        </p>
      ) : (
        <CommentEditor
          label={`Edit comment on ${comment.path}`}
          value={draft}
          submitLabel="Save"
          onChange={setDraft}
          onSubmit={() => {
            onSave(normalizeReviewBody(draft));
            setDraft(null);
          }}
          onCancel={() => setDraft(null)}
        />
      )}
    </div>
  );
}
