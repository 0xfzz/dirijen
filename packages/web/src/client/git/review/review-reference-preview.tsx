import { formatReviewLines, type PromptReference, parseReviewBatch } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';

export const ReviewReferencePreview = defineSurface('git.reviewReference', ReviewReferencePreviewView);

/** Read-only listing of a sent batch, for composer and transcript chips. */
function ReviewReferencePreviewView({ reference }: { readonly reference: PromptReference }) {
  const { comments } = parseReviewBatch(reference.data);
  return (
    <div className="max-h-72 space-y-2 overflow-auto">
      {comments.map((comment) => (
        <div key={comment.id} className="space-y-0.5">
          <div className="truncate type-identifier text-muted-foreground" title={comment.path}>
            {`${comment.path}:${formatReviewLines(comment)}${comment.stale === true ? ' (stale)' : ''}`}
          </div>
          <p className="m-0 whitespace-pre-wrap break-words type-caption text-foreground">{comment.body}</p>
        </div>
      ))}
    </div>
  );
}
