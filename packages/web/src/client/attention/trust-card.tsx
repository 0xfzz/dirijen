/**
 * `trust` — "do you trust this folder / tool / command source?"
 *
 * Trust is the kind whose whole point is remembering, so `persistence` is stated
 * plainly here, not only on the option that uses it. When the harness cannot
 * remember (`persistence: 'none'`), the wording says so and no "always" control
 * is offered — a trust prompt that resets the moment the session ends is not
 * trust, and the card must not imply otherwise.
 *
 * The persistence sentence is rendered exactly once: `OptionList`'s own caption
 * is suppressed (`showPersistenceCaption={false}`) and this card renders it.
 * A path-like `detail` (a single `/…` or `~/…` line) is drawn as a
 * target chip instead of the frame's plain paragraph, so the thing being
 * trusted reads exactly as a path.
 */

import { CopyButton, defineSurface } from '@dirijen/web-sdk/ui';
import { FolderLock } from '@phosphor-icons/react';
import { persistenceExplanation } from './capabilities.ts';
import {
  AttentionFrame,
  CardLifecycleFooter,
  type KindCardProps,
  OptionList,
  standardDecisions,
} from './card-shell.tsx';
import { DecisionButtons } from './shell/decisions.tsx';

function pathLikeDetail(detail: string | undefined): string | null {
  if (detail === undefined) return null;
  const trimmed = detail.trim();
  if (trimmed === '' || trimmed.includes('\n')) return null;
  return trimmed.startsWith('/') || trimmed.startsWith('~/') ? trimmed : null;
}

export const TrustCard = defineSurface('attention.card.trust', TrustCardView);

function TrustCardView({ request, gates, answer, busy }: KindCardProps) {
  const targetPath = pathLikeDetail(request.detail);
  return (
    <AttentionFrame request={request} hideDetail={targetPath !== null}>
      {targetPath === null ? null : (
        <div className="flex items-center gap-2 rounded-lg bg-code px-2.5 py-1.5 type-identifier">
          <FolderLock
            size={15}
            weight="duotone"
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span data-untrusted="text" className="min-w-0 flex-1 break-all text-foreground">
            {targetPath}
          </span>
          <CopyButton text={targetPath} label="Copy trusted path" className="shrink-0" />
        </div>
      )}
      <OptionList
        request={request}
        gates={gates}
        answer={answer}
        busy={busy}
        showPersistenceCaption={false}
        actions={
          <DecisionButtons
            request={request}
            gates={gates}
            answer={answer}
            busy={busy}
            specs={[{ intent: { kind: 'rejected' }, label: 'Do not trust', tone: 'outline' }]}
          />
        }
        trailing={
          <DecisionButtons
            request={request}
            gates={gates}
            answer={answer}
            busy={busy}
            specs={standardDecisions(request)}
          />
        }
      />
      <p className="type-caption text-muted-foreground">{persistenceExplanation(gates.persistence)}</p>
      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}
