/**
 * `plan` — the agent proposes a plan and waits for approval.
 *
 * Approve/Reject are `approved`/`rejected`, not option picks: a plan is a yes/no
 * gate, and the option vocabulary exists for asks that round-trip a harness
 * option id. If the adapter does send options anyway, they are shown first and
 * answered as `selected` — never silently ignored.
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

export function PlanCard({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved')) specs.push({ intent: { kind: 'approved' }, label: 'Approve plan' });
  if (canOffer(gates, 'rejected')) specs.push({ intent: { kind: 'rejected' }, label: 'Reject plan' });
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
