import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import type { Session } from '../../../shared/api.ts';
import { useSessionSync } from '../../hooks/app-context.tsx';
import type { WireClient } from '../../lib/api.ts';
import { rememberSessionTitle } from '../session-title.ts';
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
  client: WireClient;
  session: Session;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRenamed?: ((session: Session) => void) | undefined;
}) {
  const { upsertSession } = useSessionSync();
  const [title, setTitle] = useStaged(session.title ?? '');
  const action = useAction();
  const trimmed = title.trim();

  const rename = (): void => {
    if (trimmed === '' || action.pending) return;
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
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="Rename conversation">
      <DialogHeader>
        <DialogTitle>Rename conversation</DialogTitle>
        <DialogClose label="Close rename" onClick={() => onOpenChange(false)} />
      </DialogHeader>
      <DialogBody>
        <div className="space-y-2">
          <label htmlFor="rename-title" className="text-ui-sm font-medium text-foreground">
            Title
          </label>
          <Input
            id="rename-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                rename();
              }
            }}
            placeholder={session.title ?? 'A name you will recognise'}
            disabled={action.pending}
            autoFocus
          />
          <p className="text-ui-2xs text-muted-foreground">
            A name you give is kept: the harness's own suggestion never replaces it.
          </p>
          <RefusalNotice refusal={action.refusal} />
        </div>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={action.pending}>
          Cancel
        </Button>
        <Button type="button" onClick={rename} disabled={action.pending || trimmed === ''}>
          {action.pending ? 'Saving…' : 'Save'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
