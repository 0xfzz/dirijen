/**
 * Dialog state: the open request with its checks, or a draft to edit, review,
 * and confirm. Creating happens only in `create`, which the confirm button calls.
 */

import { errorMessage } from '@dirijen/web-sdk';
import type { PluginRawCall } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useState } from 'react';
import {
  API_BASE,
  type ChecksOutcome,
  type CreateOutcome,
  type DraftOutcome,
  type PullRequestDraft,
  type PullRequestSubmission,
  type PullRequestSummary,
} from './shared.ts';

type PullRequestView =
  | { readonly step: 'loading' }
  | { readonly step: 'unavailable'; readonly message: string }
  | { readonly step: 'status'; readonly pullRequest: PullRequestSummary }
  /** Created, but `gh` does not list it yet: never offer the form again. */
  | { readonly step: 'created'; readonly url: string }
  | { readonly step: 'edit'; readonly draft: PullRequestDraft }
  | { readonly step: 'confirm'; readonly draft: PullRequestDraft };

export interface PullRequestFlow {
  readonly view: PullRequestView;
  readonly busy: boolean;
  /** A failed create attempt, shown over the confirmation. */
  readonly error: string | null;
  readonly reload: () => void;
  readonly edit: (draft: PullRequestDraft) => void;
  readonly review: (draft: PullRequestDraft) => void;
  readonly create: (draft: PullRequestDraft) => void;
}

function submissionOf(draft: PullRequestDraft): PullRequestSubmission {
  const { repository, base, head, headSha, title, body } = draft;
  return { repository, base, head, headSha, title, body };
}

async function loadView(call: PluginRawCall, path: string): Promise<PullRequestView> {
  const checks = await call<ChecksOutcome>({ method: 'GET', path: `${path}/checks` });
  if (checks.state === 'unavailable') return { step: 'unavailable', message: checks.message };
  if (checks.pullRequest?.state === 'open') return { step: 'status', pullRequest: checks.pullRequest };
  const draft = await call<DraftOutcome>({ method: 'GET', path: `${path}/draft` });
  if (draft.state === 'unavailable') return { step: 'unavailable', message: draft.message };
  return { step: 'edit', draft };
}

export function usePullRequest(call: PluginRawCall, sessionId: string): PullRequestFlow {
  const path = `${API_BASE}/sessions/${encodeURIComponent(sessionId)}`;
  const [view, setView] = useState<PullRequestView>({ step: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback((): void => {
    setBusy(true);
    setError(null);
    loadView(call, path)
      .then(setView, (cause: unknown) => setView({ step: 'unavailable', message: errorMessage(cause) }))
      .finally(() => setBusy(false));
  }, [call, path]);

  useEffect(reload, [reload]);

  const create = (draft: PullRequestDraft): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    call<CreateOutcome>({ method: 'POST', path: `${path}/pull-requests`, body: submissionOf(draft) })
      .then(
        async (outcome) => {
          if (outcome.state !== 'ok') {
            setError(outcome.message);
            return;
          }
          const next = await loadView(call, path).catch(() => undefined);
          setView(next?.step === 'status' ? next : { step: 'created', url: outcome.url });
        },
        (cause: unknown) => setError(errorMessage(cause)),
      )
      .finally(() => setBusy(false));
  };

  return {
    view,
    busy,
    error,
    reload,
    edit(draft) {
      setError(null);
      setView({ step: 'edit', draft });
    },
    review(draft) {
      setView({ step: 'confirm', draft });
    },
    create,
  };
}
