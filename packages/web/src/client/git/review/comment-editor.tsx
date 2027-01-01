import { REVIEW_LIMITS } from '@dirijen/web-sdk';
import { Button, defineSurface, Textarea } from '@dirijen/web-sdk/ui';

export const CommentEditor = defineSurface('git.reviewEditor', CommentEditorView);

function CommentEditorView({
  label,
  value,
  submitLabel,
  onChange,
  onSubmit,
  onCancel,
}: {
  readonly label: string;
  readonly value: string;
  readonly submitLabel: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}) {
  const empty = value.trim() === '';
  return (
    <div data-ui="review-comment-editor" className="space-y-1.5">
      <Textarea
        autoFocus
        aria-label={label}
        placeholder="What should the agent change here?"
        rows={3}
        maxLength={REVIEW_LIMITS.bodyChars}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !empty) {
            event.preventDefault();
            onSubmit();
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" size="xs" disabled={empty} onClick={onSubmit}>
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
