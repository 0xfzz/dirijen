/**
 * `limit` — a rate/usage/budget limit was hit and the agent needs a decision.
 *
 * Continue/Stop map to `approved`/`rejected`; a limit asks a binary "spend past
 * the limit?" question, not a choice among harness options. `expiresAt` reads
 * honestly (an expired limit is over, not pending).
 */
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
  standardDecisions,
} from './card-shell.tsx';

export function LimitCard({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved')) specs.push({ intent: { kind: 'approved' }, label: 'Continue anyway' });
  if (canOffer(gates, 'rejected')) specs.push({ intent: { kind: 'rejected' }, label: 'Stop here' });
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request}>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <DecisionControls request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <BehaviourNote request={request} />
      <NoAnswerNote request={request} />
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
