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
  Field,
  Input,
  Overridable,
} from '@dirijen/web-sdk/ui';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useSessionSync } from '../../hooks/app-context.tsx';
import { shouldShowFieldError, validateRequiredText } from '../../lib/form-validation.ts';
import { rememberSessionTitle } from '../../sidebar/session-title.ts';
import { useAction, useStaged } from './action.ts';
import { RefusalNotice } from './refusal.tsx';

/**
 * Name this conversation (`sessions.rename`).
 *
 * A caller's title is marked `titleSource: 'user'` and is never overwritten by
 * a name the harness suggests later, so this is a durable decision.
 */
export function RenameDialog({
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
  const rawTitleError = validateRequiredText(title, 'Title');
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
    <Overridable
      id="dialog.renameSession"
      props={{ client, session, open, onOpenChange, onRenamed }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Rename conversation">
          <DialogHeader>
            <div className="min-w-0 flex-1">
              <DialogTitle>Rename conversation</DialogTitle>
              <DialogDescription>
                Custom names stay pinned and are never overwritten by automatic suggestions.
              </DialogDescription>
            </div>
            <DialogClose label="Close rename" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <form noValidate onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
            <DialogBody>
              <div className="space-y-2">
                <Field label="Title" htmlFor={titleFieldId} required error={titleError}>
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
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={action.pending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={action.pending}>
                {action.pending ? 'Saving…' : 'Save'}
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    />
  );
}
