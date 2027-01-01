import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { Lightning, PaperPlaneRight } from '@phosphor-icons/react';
import type { BusyBehaviour, ComposerToolbarSubmission } from './types.ts';

export const ComposerFollowUpActions = defineSurface('composer.followUpActions', ComposerFollowUpActionsView);

/**
 * While a turn runs, the draft can go after it ("Send next") or into it
 * ("Guide now"). Idle, Enter sends straight away, so these stay hidden.
 */
function ComposerFollowUpActionsView({
  canSubmit,
  sending,
  steer,
  onSend,
}: {
  readonly canSubmit: boolean;
  readonly sending: ComposerToolbarSubmission['sending'];
  readonly steer: ComposerToolbarSubmission['steer'];
  readonly onSend: (onBusy?: BusyBehaviour) => void;
}) {
  return (
    <div className="flex flex-nowrap items-center gap-1.5" data-ui="composer-follow-up-actions">
      <Button
        type="button"
        variant="outline"
        size="xs"
        shape="pill"
        onClick={() => onSend('queue')}
        disabled={!canSubmit}
        title="Send this prompt right after the current reply (Enter)"
      >
        <PaperPlaneRight size={12} aria-hidden="true" />
        {sending === 'queue' ? 'Queueing…' : 'Send next'}
      </Button>
      {steer.available ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          shape="pill"
          onClick={() => onSend('steer')}
          disabled={!canSubmit}
          title="Send this guidance into the current reply"
        >
          <Lightning size={12} aria-hidden="true" />
          {sending === 'steer' ? 'Steering…' : 'Guide now'}
        </Button>
      ) : null}
    </div>
  );
}
