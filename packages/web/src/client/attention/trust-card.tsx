/**
 * `trust` — "do you trust this folder / tool / command source?"
 *
 * Trust is the kind whose whole point is remembering, so `persistence` is stated
 * plainly here, not only on the option that uses it. When the harness cannot
 * remember (`persistence: 'none'`), the wording says so and no "always" control
 * is offered — a trust prompt that resets the moment the session ends is not
 * trust, and the card must not imply otherwise.
 */
import { persistenceExplanation } from './capabilities.ts';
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

export function TrustCard({ request, gates, answer, busy }: KindCardProps) {
  return (
    <AttentionFrame request={request}>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <p className="text-ui-2xs text-muted-foreground">{persistenceExplanation(gates.persistence)}</p>
      <DecisionControls
        request={request}
        gates={gates}
        answer={answer}
        busy={busy}
        specs={[{ intent: { kind: 'rejected' }, label: 'Do not trust' }, ...standardDecisions(request)]}
      />
      <BehaviourNote request={request} />
      <NoAnswerNote request={request} />
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
