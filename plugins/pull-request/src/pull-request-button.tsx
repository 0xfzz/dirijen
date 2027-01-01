import type { PluginRawCall } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  LoadingState,
} from '@dirijen/web-sdk/ui';
import { GitPullRequest } from '@phosphor-icons/react';
import { useState } from 'react';
import { ConfirmView, CreatedView, EditView, StatusView } from './pull-request-views.tsx';
import { type PullRequestFlow, usePullRequest } from './use-pull-request.ts';

const TITLES = {
  loading: 'Pull request',
  unavailable: 'Pull request',
  status: 'Pull request',
  created: 'Pull request created',
  edit: 'New pull request',
  confirm: 'Create this pull request?',
} as const;

function Step({ flow }: { readonly flow: PullRequestFlow }) {
  const { view, busy, error } = flow;
  if (view.step === 'edit') return <EditView draft={view.draft} onReview={flow.review} />;
  if (view.step === 'confirm') {
    return (
      <ConfirmView draft={view.draft} busy={busy} error={error} onBack={flow.edit} onCreate={flow.create} />
    );
  }
  if (view.step === 'status') {
    return <StatusView pullRequest={view.pullRequest} busy={busy} onRefresh={flow.reload} />;
  }
  if (view.step === 'created') {
    return <CreatedView url={view.url} busy={busy} onRefresh={flow.reload} />;
  }
  if (view.step === 'loading') {
    return (
      <DialogBody>
        <LoadingState size="list" role="status" label="Asking git and gh…" />
      </DialogBody>
    );
  }
  return (
    <>
      <DialogBody>
        <Alert variant="warning">
          <AlertDescription className="whitespace-pre-wrap">{view.message}</AlertDescription>
        </Alert>
      </DialogBody>
      <DialogFooter>
        <Button type="button" size="sm" loading={busy} onClick={flow.reload}>
          Try again
        </Button>
      </DialogFooter>
    </>
  );
}

function PullRequestDialog({
  call,
  sessionId,
  onClose,
}: {
  readonly call: PluginRawCall;
  readonly sessionId: string;
  readonly onClose: () => void;
}) {
  const flow = usePullRequest(call, sessionId);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogHeader>
        <DialogTitle>{TITLES[flow.view.step]}</DialogTitle>
        <DialogClose />
      </DialogHeader>
      <Step flow={flow} />
    </Dialog>
  );
}

export function PullRequestButton({
  call,
  sessionId,
}: {
  readonly call: PluginRawCall;
  readonly sessionId: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        responsiveTouch
        data-ui="pull-request-open"
        aria-label="Pull request"
        title="Open a pull request or see its checks"
        onClick={() => setOpen(true)}
        className="shrink-0 gap-1 px-1.5 text-muted-foreground hover:text-foreground @[420px]/inspector:px-2"
      >
        <GitPullRequest size={14} aria-hidden="true" />
        <span className="hidden @[420px]/inspector:inline">Pull request</span>
      </Button>
      {open ? <PullRequestDialog call={call} sessionId={sessionId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
