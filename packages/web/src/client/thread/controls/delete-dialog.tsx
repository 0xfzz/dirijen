import type { Session } from '@dirijen/web-sdk';
import type { SessionApi } from '@dirijen/web-sdk/client';
import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { Trash } from '@phosphor-icons/react';
import { sessionListTitle } from '../../sidebar/session-title.ts';
import { useAction } from './action.ts';
import { RefusalNotice } from './refusal.tsx';

export const DeleteSessionDialog = defineSurface('dialog.deleteSession', DeleteSessionDialogView);

/**
 * Remove a conversation (`sessions.delete`). Stops its process if running and
 * removes it from the list (the underlying event log on disk is preserved by core).
 */
function DeleteSessionDialogView({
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
    <Dialog
      open={open}
      dismissOnBackdrop={!action.pending}
      onOpenChange={(next) => {
        if (!next && action.pending) return;
        onOpenChange(next);
      }}
      aria-label="Delete conversation?"
      size="card"
    >
      <DialogHeader className="border-b-0 pb-3 touch-or-compact:pb-2">
        <DialogTitle>Delete conversation?</DialogTitle>
        <DialogClose
          label="Close delete conversation dialog"
          disabled={action.pending}
          onClick={() => {
            if (!action.pending) onOpenChange(false);
          }}
        />
      </DialogHeader>
      <DialogBody className="pt-0 pb-3 touch-or-compact:pt-0 touch-or-compact:pb-3">
        <div className="space-y-2 text-ui-md text-foreground">
          <p>
            Delete <span className="font-semibold">“{title}”</span>?
          </p>
          <DialogDescription>
            This stops any running process for the conversation. To hide it instead, use Archive.
          </DialogDescription>
          <RefusalNotice refusal={action.refusal} />
        </div>
      </DialogBody>
      <DialogFooter borderless>
        <Button
          type="button"
          variant="outline"
          size="sm"
          responsiveTouch
          onClick={() => onOpenChange(false)}
          disabled={action.pending}
        >
          Cancel
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          responsiveTouch
          onClick={remove}
          loading={action.pending}
        >
          <Trash size={14} aria-hidden="true" />
          <span>Delete conversation</span>
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
