/**
 * `permission` — "may I run this?" (ch. 9 §9.1).
 *
 * The canonical approval card. Its options are the harness's own allow/deny
 * variants; `allow_always` is re-worded (and hidden when `persistence` is
 * `none`) by `OptionList`. A `severity: 'dangerous'` option — and a request whose
 * options include one — is drawn destructively with a warning icon, so a
 * destructive approval never looks like a routine one.
 */
import {
  AttentionFrame,
  BehaviourNote,
  DecisionControls,
  ExpiryNote,
  type KindCardProps,
  NoAnswerNote,
  OptionList,
  standardDecisions,
} from './card-shell.tsx';

export function PermissionCard({ request, gates, answer, busy }: KindCardProps) {
  const options = request.options ?? [];
  const dangerous = options.some((option) => option.severity === 'dangerous');
  const hasRejectOption = options.some(
    (option) => option.kind === 'reject_once' || option.kind === 'reject_always',
  );

  return (
    <AttentionFrame request={request} tone={dangerous ? 'danger' : 'default'}>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />

      <DecisionControls
        request={request}
        gates={gates}
        answer={answer}
        busy={busy}
        specs={[{ intent: { kind: 'rejected' }, label: 'Decline' }, ...standardDecisions(request)]}
      />

      {hasRejectOption ? (
        <p className="text-ui-2xs text-muted-foreground">
          “Decline” records no saved rule; a “Reject” option above may be remembered by the harness.
        </p>
      ) : null}

      <BehaviourNote request={request} />
      <NoAnswerNote request={request} />
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
