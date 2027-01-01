/** The dialog's steps. Each renders its body and footer. */

import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { useState } from 'react';
import {
  type CheckState,
  isSafeRef,
  PULL_REQUEST_LIMITS,
  type PullRequestDraft,
  type PullRequestSummary,
} from './shared.ts';

const CHECK_BADGES: Readonly<Record<CheckState, 'success' | 'destructive' | 'warning' | 'secondary'>> = {
  passed: 'success',
  failed: 'destructive',
  pending: 'warning',
  skipped: 'secondary',
};

export function EditView({
  draft,
  onReview,
}: {
  readonly draft: PullRequestDraft;
  readonly onReview: (draft: PullRequestDraft) => void;
}) {
  const [base, setBase] = useState(draft.base);
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const ready = isSafeRef(base) && title.trim() !== '';
  return (
    <>
      <DialogBody className="gap-3">
        <div className="type-identifier text-muted-foreground">
          {draft.head} into {draft.repository}
        </div>
        <Field label="Base branch" error={isSafeRef(base) ? null : 'Not a valid branch name.'}>
          <Input value={base} onChange={(event) => setBase(event.target.value)} />
        </Field>
        <Field label="Title">
          <Input
            maxLength={PULL_REQUEST_LIMITS.titleChars}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="Description">
          <Textarea
            rows={7}
            maxLength={PULL_REQUEST_LIMITS.bodyChars}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          data-ui="pull-request-review"
          disabled={!ready}
          onClick={() => onReview({ ...draft, base, title: title.trim(), body })}
        >
          Review
        </Button>
      </DialogFooter>
    </>
  );
}

function Fact({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="type-caption text-muted-foreground">{label}</dt>
      <dd className="m-0 break-all type-identifier text-foreground">{value}</dd>
    </div>
  );
}

export function ConfirmView({
  draft,
  busy,
  error,
  onBack,
  onCreate,
}: {
  readonly draft: PullRequestDraft;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onBack: (draft: PullRequestDraft) => void;
  readonly onCreate: (draft: PullRequestDraft) => void;
}) {
  return (
    <>
      <DialogBody className="gap-3">
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertDescription className="whitespace-pre-wrap">{error}</AlertDescription>
          </Alert>
        )}
        <dl className="m-0 flex flex-col gap-2" data-ui="pull-request-confirmation">
          <Fact label="Repository" value={draft.repository} />
          <Fact label="Base" value={draft.base} />
          <Fact label="Head" value={draft.head} />
          <Fact label="Title" value={draft.title} />
        </dl>
        <div className="flex flex-col gap-0.5">
          <div className="type-caption text-muted-foreground">Description</div>
          <pre className="m-0 max-h-48 overflow-auto rounded-md border border-border bg-code p-2.5 type-code whitespace-pre-wrap text-foreground">
            {draft.body === '' ? '(empty)' : draft.body}
          </pre>
        </div>
        <Alert variant="info">
          <AlertDescription>
            Commit {draft.headSha.slice(0, 7)} is first pushed to {draft.remote}/{draft.branch}, never forced.
            Both actions are visible to everyone with access to the repository.
          </AlertDescription>
        </Alert>
        {draft.uncommittedChanges ? (
          <Alert variant="warning">
            <AlertDescription>Uncommitted changes in this session are not included.</AlertDescription>
          </Alert>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onBack(draft)}>
          Back
        </Button>
        <Button
          type="button"
          size="sm"
          data-ui="pull-request-create"
          loading={busy}
          onClick={() => onCreate(draft)}
        >
          Create pull request
        </Button>
      </DialogFooter>
    </>
  );
}

function OpenOnGitHub({ url }: { readonly url: string }) {
  if (url === '') return null;
  return (
    <Button asChild variant="outline" size="sm">
      <a href={url} target="_blank" rel="noreferrer">
        <ArrowSquareOut size={13} aria-hidden="true" />
        <span>Open on GitHub</span>
      </a>
    </Button>
  );
}

export function CreatedView({
  url,
  busy,
  onRefresh,
}: {
  readonly url: string;
  readonly busy: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <>
      <DialogBody>
        <p className="m-0 break-all type-body-secondary text-foreground">
          The pull request was created. {url}
        </p>
      </DialogBody>
      <DialogFooter>
        <OpenOnGitHub url={url} />
        <Button type="button" size="sm" loading={busy} onClick={onRefresh}>
          Show checks
        </Button>
      </DialogFooter>
    </>
  );
}

export function StatusView({
  pullRequest,
  busy,
  onRefresh,
}: {
  readonly pullRequest: PullRequestSummary;
  readonly busy: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <>
      <DialogBody className="gap-3">
        <div className="flex items-center gap-2">
          <Badge variant="secondary" size="sm">
            {pullRequest.draft ? 'draft' : pullRequest.state}
          </Badge>
          <span
            className="min-w-0 flex-1 truncate type-body-secondary text-foreground"
            title={pullRequest.title}
          >
            #{pullRequest.number} {pullRequest.title}
          </span>
        </div>
        {pullRequest.checks.length === 0 ? (
          <p className="m-0 type-body-secondary text-muted-foreground">No checks reported.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Checks">
            {pullRequest.checks.map((check) => (
              <li key={`${check.name} ${check.url ?? ''}`} className="flex items-center gap-2">
                <Badge variant={CHECK_BADGES[check.state]} size="sm">
                  {check.state}
                </Badge>
                {check.url === undefined ? (
                  <span className="truncate type-identifier">{check.name}</span>
                ) : (
                  <a
                    className="truncate type-identifier underline"
                    href={check.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {check.name}
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
      <DialogFooter>
        <OpenOnGitHub url={pullRequest.url} />
        <Button type="button" size="sm" loading={busy} onClick={onRefresh}>
          Refresh checks
        </Button>
      </DialogFooter>
    </>
  );
}
