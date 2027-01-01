/**
 * The fallback for an `AttentionKind` this build does not know.
 *
 * Core and `web` are separate releases: a newer adapter can emit a kind the
 * client has never heard of. Rendering nothing would silently drop a live request
 * and leave a turn blocked with no way to answer, so the generic card draws the
 * ask, any options it carries, and — only when the request carries no options of
 * its own — the fallback approve/reject set, gated exactly like the named cards.
 * When `options` exist, `OptionList` already owns the primary CTA; drawing a
 * second `Approve` beside it would offer two primaries for one decision.
 */
import { Badge, defineSurface } from '@dirijen/web-sdk/ui';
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

export const GenericCard = defineSurface('attention.card.generic', GenericCardView);

function GenericCardView({ request, gates, answer, busy }: KindCardProps) {
  const hasOptions = (request.options ?? []).length > 0;
  const specs: DecisionSpec[] = [];
  if (!hasOptions) {
    if (canOffer(gates, 'approved'))
      specs.push({ intent: { kind: 'approved' }, label: 'Approve', tone: 'default' });
    if (canOffer(gates, 'rejected'))
      specs.push({ intent: { kind: 'rejected' }, label: 'Reject', tone: 'outline' });
  }
  specs.push(...standardDecisions(request));

  return (
    <AttentionFrame request={request}>
      <p className="flex flex-wrap items-center gap-1.5 type-caption text-muted-foreground">
        <span>Unrecognised request kind</span>
        <Badge variant="outline" size="xs" mono data-untrusted="text">
          {request.kind}
        </Badge>
        <span>Showing the general controls.</span>
      </p>
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <AttentionActionFooter request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}
