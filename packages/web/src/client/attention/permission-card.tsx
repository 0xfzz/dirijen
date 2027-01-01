/**
 * `permission` — "may I run this?" (ch. 9 §9.1).
 *
 * The canonical approval card. Its options are the harness's own allow/deny
 * variants; `allow_always` is re-worded (and hidden when `persistence` is
 * `none`) by `OptionList`. A `severity: 'dangerous'` *affirmative* option —
 * and a request carrying one — is drawn destructively, so a destructive
 * approval never looks routine. A dangerous *reject* never triggers this:
 * refusal is the safe path and must not be painted as the hazard.
 *
 * The header tag names the scope a decision carries: "Session only" when the
 * harness offers a session-scoped allow, "Dangerous" when an affirmative is
 * destructive. A plain ask keeps the kind label.
 */
import { defineSurface } from '@dirijen/web-sdk/ui';
import { ShieldWarning, WarningCircle } from '@phosphor-icons/react';
import {
  AttentionFrame,
  type AttentionStatus,
  CardLifecycleFooter,
  type DecisionSpec,
  type KindCardProps,
  OptionList,
  standardDecisions,
} from './card-shell.tsx';
import { DecisionButtons, isTrailingSpec } from './shell/decisions.tsx';

const DANGEROUS_NOTE = 'This request is marked dangerous. Check the command before allowing.';

export const PermissionCard = defineSurface('attention.card.permission', PermissionCardView);

function PermissionCardView({ request, gates, answer, busy }: KindCardProps) {
  const options = request.options ?? [];
  const dangerous = options.some(
    (option) =>
      option.severity === 'dangerous' && option.kind !== 'reject_once' && option.kind !== 'reject_always',
  );
  const hasRejectOnce = options.some((option) => option.kind === 'reject_once');
  const hasRejectAlways = options.some((option) => option.kind === 'reject_always');
  const sessionOffered = options.some((option) => option.kind === 'allow_session');

  // "Decline" (a one-off, non-persisted refusal) is only a distinct choice
  // when there is no `reject_once` option saying the same thing. With a
  // `reject_always` alone, the Decline/Reject distinction is still real and
  // the footnote below earns its place; with `reject_once` both would be
  // synonym buttons for one decision.
  const specs: DecisionSpec[] = [];
  if (!hasRejectOnce) specs.push({ intent: { kind: 'rejected' }, label: 'Decline', tone: 'outline' });
  specs.push(...standardDecisions(request));
  const leadingSpecs = specs.filter((spec) => !isTrailingSpec(spec));
  const trailingSpecs = specs.filter(isTrailingSpec);

  const status: AttentionStatus | undefined = dangerous
    ? { label: 'Dangerous', tone: 'danger' }
    : sessionOffered
      ? { label: 'Session only', tone: 'neutral' }
      : undefined;
  const glyph = dangerous ? (
    <ShieldWarning size={15} className="shrink-0 text-destructive" weight="duotone" aria-hidden="true" />
  ) : (
    <WarningCircle size={15} className="shrink-0 text-muted-foreground" weight="duotone" aria-hidden="true" />
  );

  return (
    <AttentionFrame
      request={request}
      tone={dangerous ? 'danger' : 'default'}
      glyph={glyph}
      {...(status === undefined ? {} : { status })}
      {...(dangerous ? { footnote: DANGEROUS_NOTE } : {})}
    >
      <OptionList
        request={request}
        gates={gates}
        answer={answer}
        busy={busy}
        actions={
          <DecisionButtons request={request} gates={gates} answer={answer} busy={busy} specs={leadingSpecs} />
        }
        trailing={
          <DecisionButtons
            request={request}
            gates={gates}
            answer={answer}
            busy={busy}
            specs={trailingSpecs}
          />
        }
      />

      {hasRejectAlways && !hasRejectOnce ? (
        <p className="type-caption text-muted-foreground">
          “Decline” records no rule; “Reject” above may be remembered by the harness.
        </p>
      ) : null}

      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}
