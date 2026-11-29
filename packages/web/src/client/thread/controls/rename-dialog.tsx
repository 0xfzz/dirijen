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
import type { WireClient } from '../../lib/api.ts';
import { useAction, useStaged } from './action.ts';
import { RefusalNotice } from './refusal.tsx';

/**
 * Name this conversation (`sessions.rename`).
 *
 * A caller's title is marked `titleSource: 'user'` by core and is never
 * overwritten by a name the harness suggests later, so this is a real, durable
 * decision rather than a label.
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
  onRenamed?: ((title: string) => void) | undefined;
}) {
  const [title, setTitle] = useStaged(session.title ?? '');
  const action = useAction();
  const trimmed = title.trim();

  const rename = (): void => {
    action.run(async () => {
      const updated = await client.rename(session.id, { title: trimmed });
      const next = updated.title ?? trimmed;
      onOpenChange(false);
      onRenamed?.(next);
      return `Renamed to “${next}”.`;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="Rename conversation">
      <DialogHeader>
        <DialogTitle>Rename conversation</DialogTitle>
        <DialogClose label="Close rename" />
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
            placeholder={session.title ?? 'A name you will recognise'}
            disabled={action.pending}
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
