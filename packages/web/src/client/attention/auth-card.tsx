/**
 * `auth` — the harness needs a sign-in (or a URL-mode elicitation).
 *
 * The URL is agent-supplied, so it is shown as text first; a clickable link is
 * only offered when it parses as `http(s)`, and then with
 * `rel="noopener noreferrer nofollow"` so the external page cannot reach back
 * into the app. Approving here tells the harness the person has signed in.
 *
 * The handoff is a destination box, not a raw wrapped URL: the provider host
 * leads (`example.com`), the full URL stays copyable underneath, and opening
 * it is a real secondary button — never the `--brand` active-pane token worn
 * as link text.
 */
import type { AttentionRequest } from '@dirijen/web-sdk';
import { Button, CopyButton, defineSurface } from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, Globe } from '@phosphor-icons/react';
import { canOffer } from './capabilities.ts';
import {
  AttentionActionFooter,
  AttentionFrame,
  CardLifecycleFooter,
  type DecisionSpec,
  type KindCardProps,
  OptionList,
  standardDecisions,
} from './card-shell.tsx';

/** A URL only becomes a link when it is an ordinary web URL — not `javascript:`. */
function httpUrl(value: string | undefined): { safe: string; host: string } | null {
  if (value === undefined) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? { safe: parsed.toString(), host: parsed.host }
      : null;
  } catch {
    return null;
  }
}

function SignInLink({ request }: { request: AttentionRequest }) {
  if (request.url === undefined) return null;
  const parsed = httpUrl(request.url);
  if (parsed === null) {
    return (
      <div className="space-y-1 rounded-lg bg-muted/35 px-3 py-2.5">
        <p data-untrusted="text" className="type-identifier break-all text-foreground">
          {request.url}
        </p>
        <p className="text-ui-xs font-medium text-warning">Blocked non-HTTP sign-in link</p>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/35 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <Globe size={15} weight="duotone" className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <div data-untrusted="text" className="truncate text-ui-sm font-semibold text-foreground">
            {parsed.host}
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <span
              data-untrusted="text"
              className="min-w-0 flex-1 truncate type-identifier text-muted-foreground"
              title={request.url}
            >
              {request.url}
            </span>
            <CopyButton text={request.url} label="Copy sign-in URL" className="shrink-0" />
          </div>
        </div>
      </div>
      <Button asChild variant="secondary" size="sm" responsiveTouch className="shrink-0">
        <a href={parsed.safe} target="_blank" rel="noopener noreferrer nofollow">
          Open sign-in
          <ArrowSquareOut size={13} aria-hidden="true" />
        </a>
      </Button>
    </div>
  );
}

export const AuthCard = defineSurface('attention.card.auth', AuthCardView);

function AuthCardView({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved'))
    specs.push({ intent: { kind: 'approved' }, label: "I've signed in", tone: 'default' });
  if (canOffer(gates, 'rejected'))
    specs.push({ intent: { kind: 'rejected' }, label: 'Not now', tone: 'outline' });
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request}>
      <SignInLink request={request} />
      <p className="type-caption text-muted-foreground">
        Finish signing in on that page, then approve here so the harness picks the session up.
      </p>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <AttentionActionFooter request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}
