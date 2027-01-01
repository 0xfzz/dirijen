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

import { type AttentionRequest, isProtectedSurface } from '@dirijen/web-sdk';
import type { DisplayInput } from '@dirijen/web-sdk/display';
import { Clock } from '@phosphor-icons/react';
import { type ComponentType, useMemo } from 'react';
import { DisplayTarget } from '../display/target.tsx';
import { AuthCard } from './auth-card.tsx';
import { type AttentionCapabilities, type AttentionGates, gatesFor } from './capabilities.ts';
import { AttentionBusyContext, AttentionFrame, InformationOnlyCard, kindLabel } from './card-shell.tsx';
import { AttentionClockProvider, useAttentionCountdown } from './clock.tsx';
import type { AttentionKind } from './contract.ts';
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

type BuiltInCardProps = Omit<AttentionCardProps, 'capabilities'> & { gates: AttentionGates };

/**
 * One registry for the built-in cards. Adding a new `AttentionKind` fails the
 * build until a card is registered here — callers never edit this dispatcher.
 */
const CARDS = {
  permission: PermissionCard,
  question: QuestionCard,
  form: FormCard,
  plan: PlanCard,
  auth: AuthCard,
  trust: TrustCard,
  limit: LimitCard,
} satisfies Record<AttentionKind, ComponentType<BuiltInCardProps>>;

/** The adapter does not emit this kind at all — say so instead of drawing dead buttons. */
function UnsupportedKindCard({ request }: { request: AttentionRequest }) {
  return (
    <AttentionFrame request={request} tone="danger">
      <p className="type-caption text-destructive">
        This harness does not emit “{kindLabel(request.kind)}” requests, so there is nothing here it can
        accept an answer for.
      </p>
    </AttentionFrame>
  );
}

/** Past its deadline: over, not pending. Nothing to answer, so no controls. */
function ExpiredCard({ request }: { request: AttentionRequest }) {
  return (
    <AttentionFrame
      request={request}
      tone="danger"
      glyph={<Clock size={15} className="shrink-0 text-destructive" weight="duotone" aria-hidden="true" />}
      status={{ label: 'Expired', tone: 'danger' }}
      footnote="Expired. The request was denied by default."
    />
  );
}

/**
 * The built-in card selection: expiry and capability gating first, then the kind
 * switch. This is what the priority-0 `attention.request` translator delegates
 * to; plugin translators at priority > 0 may wrap or replace it.
 */
export function BuiltInAttentionView(props: AttentionCardProps) {
  return (
    <AttentionClockProvider expiresAt={props.request.expiresAt}>
      <AttentionBusyContext.Provider value={props.busy}>
        <BuiltInAttentionViewBody {...props} />
      </AttentionBusyContext.Provider>
    </AttentionClockProvider>
  );
}

function BuiltInAttentionViewBody({ request, capabilities, answer, busy }: AttentionCardProps) {
  const gates = gatesFor(capabilities);
  // Ticks only while a deadline exists, so the card swaps to ExpiredCard the
  // moment the deadline passes without waiting for an external re-render.
  const { expired } = useAttentionCountdown(request.expiresAt);

  // Expiry is checked before capability gating: an expired request is over
  // regardless of what the harness could have accepted.
  if (expired) {
    return <ExpiredCard request={request} />;
  }

  if (!gates.structured) {
    return <InformationOnlyCard request={request} gates={gates} />;
  }

  if (!gates.supportsKind(request.kind)) {
    return <UnsupportedKindCard request={request} />;
  }

  const props = { request, gates, answer, busy };
  // A plugin may hand us a kind core does not know; draw a generic card rather
  // than nothing, but the registry above is exhaustive for every core kind.
  const Card =
    (CARDS as Partial<Record<string, ComponentType<BuiltInCardProps>>>)[request.kind] ?? GenericCard;
  return <Card {...props} />;
}

/**
 * Route an attention request through the Unified Display Adapter, falling back
 * to `BuiltInAttentionView` when no translator claims it. Protected kinds
 * (permission, trust, auth) skip translators, so an approval prompt always shows
 * what the harness actually asked.
 */
export function AttentionCard(props: AttentionCardProps) {
  const { request, capabilities, answer, busy } = props;
  const input = useMemo<DisplayInput>(
    () => ({
      id: `attention:${request.id}`,
      domain: 'attention.request',
      kind: request.kind,
      surface: 'attention',
      payload: { request, capabilities, answer, busy },
      context: { compact: false, ...(capabilities !== undefined ? { capabilities } : {}) },
    }),
    [request, capabilities, answer, busy],
  );
  const builtIn = <BuiltInAttentionView {...props} />;
  return (
    <AttentionClockProvider expiresAt={request.expiresAt}>
      {isProtectedSurface(`attention.card.${request.kind}`) ? (
        builtIn
      ) : (
        <DisplayTarget input={input} fallback={builtIn} />
      )}
    </AttentionClockProvider>
  );
}
