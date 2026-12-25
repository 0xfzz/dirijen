import { APP_NAME, type Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Overridable,
} from '@dirijen/web-sdk/ui';
import { Trash } from '@phosphor-icons/react';
import { sessionListTitle } from '../../sidebar/session-title.ts';
import { useAction } from './action.ts';
import { RefusalNotice } from './refusal.tsx';

/**
 * Remove a conversation (`sessions.delete`). Stops its process if running and
 * removes it from the list (the underlying event log on disk is preserved by core).
 */
export function DeleteSessionDialog({
  client,
  session,
  open,
  onOpenChange,
  onDeleted,
}: {
  client: Pick<SessionApi, 'deleteSession'>;
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: ((sessionId: string) => void) | undefined;
}) {
  const action = useAction();
  const title = sessionListTitle(session);

  const remove = (): void => {
    action.run(async () => {
      await client.deleteSession(session.id);
      onOpenChange(false);
      onDeleted?.(session.id);
      return `Deleted “${title}”.`;
    });
  };

  return (
    <Overridable
      id="dialog.deleteSession"
      props={{ client, session, open, onOpenChange, onDeleted }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Delete conversation">
          <DialogHeader>
            <DialogTitle>Delete conversation</DialogTitle>
            <DialogClose label="Close delete dialog" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogBody>
            <div className="space-y-2.5 text-ui-md text-foreground">
              <p>
                Remove <span className="font-semibold">“{title}”</span> from {APP_NAME}?
              </p>
              <p className="text-ui-sm text-muted-foreground">
                Any running process for this conversation will be stopped. If you only want to hide it from
                the active list, use <span className="font-medium text-foreground">Archive</span> instead.
              </p>
              <RefusalNotice refusal={action.refusal} />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={action.pending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={remove}
              disabled={action.pending}
              className="gap-1.5"
            >
              <Trash size={14} aria-hidden="true" />
              <span>{action.pending ? 'Deleting…' : 'Delete'}</span>
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    />
  );
}
