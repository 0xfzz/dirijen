/**
 * `limit` — a rate/usage/budget limit was hit and the agent needs a decision.
 *
 * Continue/Stop map to `approved`/`rejected`; a limit asks a binary "spend past
 * the limit?" question, not a choice among harness options. `expiresAt` reads
 * honestly (an expired limit is over, not pending).
 */
import { defineSurface } from '@dirijen/web-sdk/ui';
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

export const LimitCard = defineSurface('attention.card.limit', LimitCardView);

function LimitCardView({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved'))
    specs.push({ intent: { kind: 'approved' }, label: 'Continue anyway', tone: 'default' });
  if (canOffer(gates, 'rejected'))
    specs.push({ intent: { kind: 'rejected' }, label: 'Stop here', tone: 'outline' });
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request}>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <AttentionActionFooter request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}
