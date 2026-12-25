import type { Session } from '@dirijen/web-sdk';
import { ActionBar, Button, Slot } from '@dirijen/web-sdk/ui';
import { composerActionScope } from './scope.ts';
import type { BusyBehaviour, ComposerToolbarSubmission } from './types.ts';

export function ComposerSecondaryStatus({
  session,
  busy,
  showFollowUpActions,
  canSubmit,
  sending,
  steer,
  onSend,
}: {
  readonly session: Session;
  readonly busy: boolean;
  readonly showFollowUpActions: boolean;
  readonly canSubmit: boolean;
  readonly sending: ComposerToolbarSubmission['sending'];
  readonly steer: ComposerToolbarSubmission['steer'];
  readonly onSend: (onBusy?: BusyBehaviour) => void;
}) {
  const statusScope = composerActionScope(session);
  const statusContext = { ...statusScope, sessionId: session.id, session, busy };
  return (
    <div className="space-y-2.5" data-ui="composer-secondary-status">
      {showFollowUpActions ? (
        <div className="flex flex-wrap items-center gap-1.5" data-ui="composer-follow-up-actions">
          <Button
            type="button"
            variant={canSubmit ? 'default' : 'secondary'}
            size="xs"
            shape="pill"
            onClick={() => onSend('queue')}
            disabled={!canSubmit}
            title="Queue this prompt to run right after the current reply (Enter)"
          >
            {sending === 'queue' ? 'Queueing…' : 'Queue'}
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
              {sending === 'steer' ? 'Steering…' : 'Steer'}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ActionBar location="composer.toolbar.right" scope={statusScope} />
      <Slot
        id="composer.actions.right"
        context={{ ...statusContext, showStats: true }}
        className="flex flex-wrap items-center gap-1.5"
      />
      <Slot id="composer.status" context={statusContext} className="flex flex-wrap items-center gap-1.5" />
    </div>
  );
}
