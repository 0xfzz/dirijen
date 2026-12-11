/**
 * `permission` — "may I run this?" (ch. 9 §9.1).
 *
 * The canonical approval card. Its options are the harness's own allow/deny
 * variants; `allow_always` is re-worded (and hidden when `persistence` is
 * `none`) by `OptionList`. A `severity: 'dangerous'` *affirmative* option —
 * and a request carrying one — is drawn destructively, so a destructive
 * approval never looks routine. A dangerous *reject* never triggers this:
 * refusal is the safe path and must not be painted as the hazard.
 */
import {
  AttentionActionFooter,
  AttentionFrame,
  CardLifecycleFooter,
  type DecisionSpec,
  type KindCardProps,
  OptionList,
  standardDecisions,
} from './card-shell.tsx';

export function PermissionCard({ request, gates, answer, busy }: KindCardProps) {
  const options = request.options ?? [];
  const dangerous = options.some(
    (option) =>
      option.severity === 'dangerous' && option.kind !== 'reject_once' && option.kind !== 'reject_always',
  );
  const hasRejectOnce = options.some((option) => option.kind === 'reject_once');
  const hasRejectAlways = options.some((option) => option.kind === 'reject_always');

  // "Decline" (a one-off, non-persisted refusal) is only a distinct choice
  // when there is no `reject_once` option saying the same thing. With a
  // `reject_always` alone, the Decline/Reject distinction is still real and
  // the footnote below earns its place; with `reject_once` both would be
  // synonym buttons for one decision.
  const specs: DecisionSpec[] = [];
  if (!hasRejectOnce) specs.push({ intent: { kind: 'rejected' }, label: 'Decline', tone: 'outline' });
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request} tone={dangerous ? 'danger' : 'default'}>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />

      <AttentionActionFooter request={request} gates={gates} answer={answer} busy={busy} specs={specs} />

      {hasRejectAlways && !hasRejectOnce ? (
        <p className="text-ui-2xs text-muted-foreground">
          “Decline” records no rule; “Reject” above may be remembered by the harness.
        </p>
      ) : null}

      <CardLifecycleFooter request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
