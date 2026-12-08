import {
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Overridable,
} from '@dirijen/web-sdk/ui';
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
    <Overridable
      id="dialog.policy"
      props={{ open, onOpenChange, sessionId }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Policy rules">
          <DialogHeader>
            <div className="min-w-0 flex-1">
              <DialogTitle>Policy rules</DialogTitle>
              <DialogDescription>
                Inspect decisions or add approval rules for AI assistants.
              </DialogDescription>
            </div>
            <DialogClose label="Close policy rules" onClick={() => onOpenChange(false)} />
          </DialogHeader>

          <DialogBody>
            <PolicyPanel sessionId={sessionId} />
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    />
  );
}
