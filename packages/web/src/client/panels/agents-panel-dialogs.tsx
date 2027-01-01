import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  defineSurface,
  Input,
  Label,
  SegmentedControl,
} from '@dirijen/web-sdk/ui';

export interface AgentsCancelAllDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeDescendants: readonly CoordParticipantDto[];
  readonly reason: string;
  readonly onReasonChange: (reason: string) => void;
  readonly error: string | null;
  readonly cancelling: boolean;
  readonly onConfirm: () => Promise<void>;
}

export const AgentsCancelAllDialog = defineSurface('dialog.cancelAgents', AgentsCancelAllDialogView);

function AgentsCancelAllDialogView({
  open,
  onOpenChange,
  activeDescendants,
  reason,
  onReasonChange,
  error,
  cancelling,
  onConfirm,
}: AgentsCancelAllDialogProps) {
  return (
    <Dialog
      role="alertdialog"
      open={open}
      dismissOnBackdrop={!cancelling}
      onOpenChange={(next) => {
        if (!next && !cancelling) onOpenChange(false);
      }}
    >
      {open ? (
        <>
          <DialogHeader>
            <DialogTitle>{`Cancel ${activeDescendants.length} active agent${activeDescendants.length === 1 ? '' : 's'}?`}</DialogTitle>
            <DialogDescription>
              Cancels every active descendant in this run, including their pending questions.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <div className="max-h-40 overflow-y-auto rounded-lg border border-border p-2">
              <ul className="m-0 list-none space-y-1 text-ui-xs">
                {activeDescendants.map((participant) => (
                  <li key={participant.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">{participant.name?.trim() || participant.role}</span>
                    <Badge variant="outline" size="sm">
                      {participant.state}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-1">
              <Label htmlFor="cancel-all-reason" className="text-ui-xs text-muted-foreground">
                Reason (optional)
              </Label>
              <Input
                id="cancel-all-reason"
                value={reason}
                onChange={(event) => onReasonChange(event.target.value)}
                placeholder="Stopped by user"
                className="h-8 text-ui-xs"
              />
            </div>
            {error !== null ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={cancelling}
              onClick={() => onOpenChange(false)}
            >
              Keep running
            </Button>
            <Button
              type="button"
              size="xs"
              variant="destructive"
              loading={cancelling}
              disabled={cancelling}
              onClick={() => void onConfirm()}
            >
              {cancelling ? 'Cancelling…' : 'Cancel all'}
            </Button>
          </DialogFooter>
        </>
      ) : null}
    </Dialog>
  );
}

export interface AgentsCloseRunDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly state: 'cancelled' | 'completed';
  readonly onStateChange: (state: 'cancelled' | 'completed') => void;
  readonly reason: string;
  readonly onReasonChange: (reason: string) => void;
  readonly error: string | null;
  readonly closing: boolean;
  readonly onConfirm: () => Promise<void>;
}

export const AgentsCloseRunDialog = defineSurface('dialog.closeRun', AgentsCloseRunDialogView);

function AgentsCloseRunDialogView({
  open,
  onOpenChange,
  state,
  onStateChange,
  reason,
  onReasonChange,
  error,
  closing,
  onConfirm,
}: AgentsCloseRunDialogProps) {
  return (
    <Dialog
      role="alertdialog"
      open={open}
      dismissOnBackdrop={!closing}
      onOpenChange={(next) => {
        if (!next && !closing) onOpenChange(false);
      }}
    >
      {open ? (
        <>
          <DialogHeader>
            <DialogTitle>Close coordination run?</DialogTitle>
            <DialogDescription>
              Marks this run finished and cancels any remaining active child agents.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <SegmentedControl<'cancelled' | 'completed'>
              aria-label="Run close state"
              value={state}
              onValueChange={onStateChange}
              options={[
                { value: 'cancelled', label: 'Cancel run' },
                { value: 'completed', label: 'Mark completed' },
              ]}
            />
            <div className="space-y-1">
              <Label htmlFor="close-run-reason" className="text-ui-xs text-muted-foreground">
                Reason (optional)
              </Label>
              <Input
                id="close-run-reason"
                value={reason}
                onChange={(event) => onReasonChange(event.target.value)}
                placeholder="Closed by operator"
                className="h-8 text-ui-xs"
              />
            </div>
            {error !== null ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={closing}
              onClick={() => onOpenChange(false)}
            >
              Keep active
            </Button>
            <Button
              type="button"
              size="xs"
              variant={state === 'cancelled' ? 'destructive' : 'default'}
              disabled={closing}
              onClick={() => void onConfirm()}
            >
              {closing ? 'Closing…' : state === 'cancelled' ? 'Cancel run' : 'Complete run'}
            </Button>
          </DialogFooter>
        </>
      ) : null}
    </Dialog>
  );
}
