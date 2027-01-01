import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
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
            <DialogClose disabled={cancelling} />
          </DialogHeader>
          <DialogBody className="space-y-3">
            <DialogDescription>
              Cancels every active descendant in this run, including their pending questions.
            </DialogDescription>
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
            <Field label="Reason (optional)">
              <Input
                size="sm"
                value={reason}
                onChange={(event) => onReasonChange(event.target.value)}
                placeholder="Stopped by user"
              />
            </Field>
            {error !== null ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              responsiveTouch
              disabled={cancelling}
              onClick={() => onOpenChange(false)}
            >
              Keep running
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              responsiveTouch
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
            <DialogClose disabled={closing} />
          </DialogHeader>
          <DialogBody className="space-y-3">
            <DialogDescription>
              Marks this run finished and cancels any remaining active child agents.
            </DialogDescription>
            <SegmentedControl<'cancelled' | 'completed'>
              aria-label="Run close state"
              value={state}
              onValueChange={onStateChange}
              options={[
                { value: 'cancelled', label: 'Cancel run' },
                { value: 'completed', label: 'Mark completed' },
              ]}
            />
            <Field label="Reason (optional)">
              <Input
                size="sm"
                value={reason}
                onChange={(event) => onReasonChange(event.target.value)}
                placeholder="Closed by operator"
              />
            </Field>
            {error !== null ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              responsiveTouch
              disabled={closing}
              onClick={() => onOpenChange(false)}
            >
              Keep active
            </Button>
            <Button
              type="button"
              size="sm"
              variant={state === 'cancelled' ? 'destructive' : 'default'}
              responsiveTouch
              loading={closing}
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
