/**
 * `auth` — the harness needs a sign-in (or a URL-mode elicitation).
 *
 * The URL is agent-supplied, so it is shown as text first; a clickable link is
 * only offered when it parses as `http(s)`, and then with
 * `rel="noopener noreferrer nofollow"` so the external page cannot reach back
 * into the app. Approving here tells the harness the person has signed in.
 */
import { ArrowSquareOut } from '@phosphor-icons/react';
import type { AttentionRequest } from '../../shared/api.ts';
import { canOffer } from './capabilities.ts';
import {
  AttentionFrame,
  BehaviourNote,
  DecisionControls,
  type DecisionSpec,
  ExpiryNote,
  type KindCardProps,
  NoAnswerNote,
  OptionList,
  SafeText,
  standardDecisions,
} from './card-shell.tsx';

/** A URL only becomes a link when it is an ordinary web URL — not `javascript:`. */
function httpUrl(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function SignInLink({ request }: { request: AttentionRequest }) {
  if (request.url === undefined) return null;
  const safe = httpUrl(request.url);
  return (
    <div className="space-y-1 rounded-md border border-border bg-background/60 p-2">
      <SafeText mono className="text-foreground">
        {request.url}
      </SafeText>
      {safe === null ? null : (
        <a
          href={safe}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="inline-flex items-center gap-1 text-ui-sm text-primary underline underline-offset-4"
        >
          Open sign-in page
          <ArrowSquareOut size={12} aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

export function AuthCard({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved')) specs.push({ intent: { kind: 'approved' }, label: 'I have signed in' });
  if (canOffer(gates, 'rejected')) specs.push({ intent: { kind: 'rejected' }, label: 'Not now' });
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request}>
      <SignInLink request={request} />
      <p className="text-ui-2xs text-muted-foreground">
        Finish signing in on that page, then approve here so the harness picks the session up.
      </p>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <DecisionControls request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <BehaviourNote request={request} />
      <NoAnswerNote request={request} />
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
