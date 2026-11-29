/**
 * The fallback for an `AttentionKind` this build does not know.
 *
 * Core and `web` are separate releases: a newer adapter can emit a kind the
 * client has never heard of. Rendering nothing would silently drop a live request
 * and leave a turn blocked with no way to answer, so the generic card draws the
 * ask, any options it carries, and the full approve/reject/cancel/defer set —
 * gated exactly like the named cards.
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

export function GenericCard({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved')) specs.push({ intent: { kind: 'approved' }, label: 'Approve' });
  if (canOffer(gates, 'rejected')) specs.push({ intent: { kind: 'rejected' }, label: 'Reject' });
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request}>
      <p className="text-ui-2xs text-muted-foreground">
        Unrecognised request kind “{request.kind}”. Showing the general controls.
      </p>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <DecisionControls request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <BehaviourNote request={request} />
      <NoAnswerNote request={request} />
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}
