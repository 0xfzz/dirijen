/**
 * The one entry point the thread uses: pick the card for a request.
 *
 * Two things happen before the kind is dispatched, because they override the
 * kind entirely:
 *
 *   - **no structured channel** (`attention.structured === false`) — §9.3: show
 *     the ask as information, draw no answer controls, because none could be
 *     delivered back to the harness.
 *   - **expired** — a past `expiresAt` means the answer would only ever come back
 *     `expired`; the card says so and stops offering buttons.
 *
 * An unrecognised kind falls through to `GenericCard`, never to nothing.
 */
import { Info, Warning } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import type { AttentionRequest } from '../../shared/api.ts';
import { AuthCard } from './auth-card.tsx';
import { type AttentionCapabilities, gatesFor } from './capabilities.ts';
import { AttentionFrame, ExpiryNote, InformationOnlyCard, kindLabel, SafeText } from './card-shell.tsx';
import type { AnswerIntent } from './encoding.ts';
import { FormCard } from './form-card.tsx';
import { GenericCard } from './generic-card.tsx';
import { LimitCard } from './limit-card.tsx';
import { PermissionCard } from './permission-card.tsx';
import { PlanCard } from './plan-card.tsx';
import { QuestionCard } from './question-card.tsx';
import { TrustCard } from './trust-card.tsx';

export interface AttentionCardProps {
  request: AttentionRequest;
  capabilities: AttentionCapabilities | undefined;
  answer: (intent: AnswerIntent) => void;
  busy: boolean;
}

/** The adapter does not emit this kind at all — say so instead of drawing dead buttons. */
function UnsupportedKindCard({ request }: { request: AttentionRequest }) {
  return (
    <AttentionFrame request={request} tone="danger">
      {request.detail === undefined ? null : <SafeText>{request.detail}</SafeText>}
      <p className="flex items-start gap-1.5 text-ui-2xs text-foreground">
        <Warning size={12} weight="bold" aria-hidden="true" className="mt-0.5 shrink-0 text-destructive" />
        <span>
          This harness does not emit “{kindLabel(request.kind)}” requests, so there is nothing here it can
          accept an answer for.
        </span>
      </p>
    </AttentionFrame>
  );
}

/** Past its deadline: over, not pending. */
function ExpiredCard({ request }: { request: AttentionRequest }) {
  return (
    <AttentionFrame request={request}>
      {request.detail === undefined ? null : <SafeText>{request.detail}</SafeText>}
      <ExpiryNote request={request} now={Date.now()} />
      <p className="flex items-start gap-1.5 text-ui-2xs text-muted-foreground">
        <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>This request can no longer be answered.</span>
      </p>
      <Badge variant="outline" className="w-fit">
        expired
      </Badge>
    </AttentionFrame>
  );
}

export function AttentionCard({ request, capabilities, answer, busy }: AttentionCardProps) {
  const gates = gatesFor(capabilities);

  // Expiry is checked before capability gating: an expired request is over
  // regardless of what the harness could have accepted.
  if (request.expiresAt !== undefined && request.expiresAt <= Date.now()) {
    return <ExpiredCard request={request} />;
  }

  if (!gates.structured) {
    return <InformationOnlyCard request={request} gates={gates} />;
  }

  if (!gates.supportsKind(request.kind)) {
    return <UnsupportedKindCard request={request} />;
  }

  const props = { request, gates, answer, busy };

  switch (request.kind) {
    case 'permission':
      return <PermissionCard {...props} />;
    case 'question':
      return <QuestionCard {...props} />;
    case 'form':
      return <FormCard {...props} />;
    case 'plan':
      return <PlanCard {...props} />;
    case 'auth':
      return <AuthCard {...props} />;
    case 'trust':
      return <TrustCard {...props} />;
    case 'limit':
      return <LimitCard {...props} />;
    default:
      return <GenericCard {...props} />;
  }
}
