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
  Field,
  Input,
} from '@dirijen/web-sdk/ui';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { shouldShowFieldError, validateRequiredText } from '../../lib/form-validation.ts';
import { rememberSessionTitle } from '../../sidebar/session-title.ts';
import { useAction, useStaged } from './action.ts';
import { RefusalNotice } from './refusal.tsx';

export const RenameDialog = defineSurface('dialog.renameSession', RenameDialogView);

/**
 * Name this conversation (`sessions.rename`).
 *
 * A caller's title is marked `titleSource: 'user'` and is never overwritten by
 * a name the harness suggests later, so this is a durable decision.
 */
function RenameDialogView({
  client,
  session,
  open,
  onOpenChange,
  onRenamed,
}: {
  client: Pick<SessionApi, 'rename'>;
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRenamed?: ((session: Session) => void) | undefined;
}) {
  const { upsertSession } = useSessionSync();
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleFieldId = useId();
  const [title, setTitle] = useStaged(session.title ?? '');
  const [touched, setTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const action = useAction();

  useEffect(() => {
    if (!open) {
      setTouched(false);
      setAttempted(false);
    }
  }, [open]);

  const trimmed = title.trim();
  const rawTitleError = validateRequiredText(title, 'Conversation name');
  const titleError = shouldShowFieldError(touched, attempted, rawTitleError);

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (action.pending) return;
    setAttempted(true);
    if (rawTitleError !== null) {
      titleInputRef.current?.focus();
      return;
    }
    action.run(async () => {
      const updated = await client.rename(session.id, { title: trimmed });
      const next = updated.title ?? trimmed;
      rememberSessionTitle(session.id, next);
      upsertSession(updated);
      onOpenChange(false);
      onRenamed?.(updated);
      return `Renamed to “${next}”.`;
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
      aria-label="Rename conversation"
      size="card"
    >
      <DialogHeader className="border-b-0 pb-3 touch-or-compact:pb-2">
        <div className="min-w-0 flex-1">
          <DialogTitle>Rename conversation</DialogTitle>
          <DialogDescription className="sr-only">
            Custom names stay pinned and are never overwritten by automatic suggestions.
          </DialogDescription>
        </div>
        <DialogClose
          label="Close rename conversation dialog"
          disabled={action.pending}
          onClick={() => {
            if (!action.pending) onOpenChange(false);
          }}
        />
      </DialogHeader>
      <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <DialogBody className="pt-0 pb-3 touch-or-compact:pt-0 touch-or-compact:pb-3">
          <div className="space-y-2">
            <Field label="Conversation name" htmlFor={titleFieldId} error={titleError}>
              <Input
                ref={titleInputRef}
                id={titleFieldId}
                value={title}
                required
                onChange={(event) => setTitle(event.target.value)}
                onBlur={() => setTouched(true)}
                placeholder={session.title ?? 'A name you will recognise'}
                enterKeyHint="done"
                disabled={action.pending}
                autoFocus
              />
            </Field>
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
          <Button type="submit" size="sm" responsiveTouch loading={action.pending}>
            Confirm
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
