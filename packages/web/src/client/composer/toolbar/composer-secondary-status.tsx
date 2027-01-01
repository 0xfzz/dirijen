import type { Session } from '@dirijen/web-sdk';
import { ActionBar, defineSurface, Slot } from '@dirijen/web-sdk/ui';
import { composerActionScope } from './scope.ts';

export const ComposerSecondaryStatus = defineSurface('composer.secondaryStatus', ComposerSecondaryStatusView);

/** Status panel content behind the context meter: contributed actions and status slots. */
function ComposerSecondaryStatusView({
  session,
  busy,
}: {
  readonly session: Session;
  readonly busy: boolean;
}) {
  const statusScope = composerActionScope(session);
  const statusContext = { ...statusScope, sessionId: session.id, session, busy };
  return (
    <div className="space-y-2.5" data-ui="composer-secondary-status">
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
