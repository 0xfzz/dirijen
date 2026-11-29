import { ShieldWarning } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog.tsx';
import { PolicyPanel } from './policy-panel.tsx';

interface PolicyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId?: string | undefined;
}

/**
 * Global policy manager modal — keeps heavy policy forms (Explain / Add / Load)
 * out of the conversation inspector while remaining one click away.
 */
export function PolicyDialog({ open, onOpenChange, sessionId }: PolicyDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} aria-label="Policy rules">
      <DialogHeader>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <ShieldWarning size={18} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <DialogTitle>Policy rules</DialogTitle>
            <DialogDescription>Inspect decisions or add approval rules for harnesses.</DialogDescription>
          </div>
        </div>
        <DialogClose label="Close policy rules" onClick={() => onOpenChange(false)} />
      </DialogHeader>

      <DialogBody>
        <PolicyPanel sessionId={sessionId} />
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
