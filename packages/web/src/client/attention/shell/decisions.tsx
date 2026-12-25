import type { AttentionRequest } from '@dirijen/web-sdk';
import { Button } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ReactNode } from 'react';
import { canOffer } from '../capabilities.ts';
import { type AnswerIntent, intentOutcome } from '../encoding.ts';
import type { KindCardProps } from './types.ts';

export interface DecisionSpec {
  intent: AnswerIntent;
  label: string;
  /** Visual weight; `dangerous` is drawn destructively with a warning icon. */
  tone?: 'default' | 'outline' | 'ghost' | 'dangerous';
}

function decisionVariant(tone: DecisionSpec['tone']): 'default' | 'outline' | 'ghost' | 'destructive' {
  switch (tone) {
    case 'default':
      return 'default';
    case 'ghost':
      return 'ghost';
    case 'dangerous':
      return 'destructive';
    default:
      return 'outline';
  }
}

/**
 * Each is gated twice — by the adapter's `outcomes` and, for `deferred`, by
 * `request.canDefer`. A control whose outcome the harness does not accept is not
 * drawn, because pressing it would only ever return `not_supported`.
 */
function isTrailingSpec(spec: DecisionSpec): boolean {
  return spec.intent.kind === 'deferred' || spec.intent.kind === 'cancelled' || spec.tone === 'ghost';
}

function DecisionButton({
  spec,
  answer,
  busy,
}: {
  spec: DecisionSpec;
  answer: KindCardProps['answer'];
  busy: boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={decisionVariant(spec.tone)}
      disabled={busy}
      onClick={() => answer(spec.intent)}
      className="touch-or-compact:min-h-10"
    >
      {spec.label}
    </Button>
  );
}

/**
 * The footer buttons that are not a flat option: approve/reject/cancel/defer.
 * Decision controls sit on the left; escape hatches (defer/cancel, always
 * `ghost`) trail on the right (`ml-auto`), so the primary action is never
 * crowded by the exits. Every button is `size="sm"` on desktop and a 40px
 * touch target on mobile — one height across all eight cards.
 */
export function DecisionControls({
  request,
  gates,
  specs,
  answer,
  busy,
  leading,
  className,
}: KindCardProps & {
  specs: readonly DecisionSpec[];
  leading?: ReactNode;
  className?: string;
}) {
  const offered = specs.filter((spec) => {
    const type = intentOutcome(spec.intent);
    if (type === 'deferred' && !request.canDefer) return false;
    return canOffer(gates, type);
  });

  if (offered.length === 0 && leading === undefined) return null;

  const leadingSpecs = offered.filter((spec) => !isTrailingSpec(spec));
  const trailingSpecs = offered.filter((spec) => isTrailingSpec(spec));

  return (
    <div className={cn('flex flex-wrap items-center gap-2 pt-1', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        {leading}
        {leadingSpecs.map((spec) => (
          <DecisionButton
            key={`${intentOutcome(spec.intent)}:${spec.label}`}
            spec={spec}
            answer={answer}
            busy={busy}
          />
        ))}
      </div>
      {trailingSpecs.length === 0 ? null : (
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {trailingSpecs.map((spec) => (
            <DecisionButton
              key={`${intentOutcome(spec.intent)}:${spec.label}`}
              spec={spec}
              answer={answer}
              busy={busy}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The one unified action row every card ends with: primary (and any leading
 * submit control a form card supplies) on the left, escape hatches trailing.
 */
export function AttentionActionFooter({
  request,
  gates,
  specs,
  answer,
  busy,
  leading,
  className,
}: KindCardProps & {
  specs: readonly DecisionSpec[];
  leading?: ReactNode;
  className?: string;
}) {
  return (
    <DecisionControls
      request={request}
      gates={gates}
      specs={specs}
      answer={answer}
      busy={busy}
      leading={leading}
      {...(className !== undefined ? { className } : {})}
    />
  );
}

/** The common trailing decisions every kind can offer, gated downstream. */
export function standardDecisions(request: AttentionRequest): DecisionSpec[] {
  const specs: DecisionSpec[] = [];
  if (request.canDefer) specs.push({ intent: { kind: 'deferred' }, label: 'Decide later', tone: 'ghost' });
  specs.push({ intent: { kind: 'cancelled' }, label: 'Cancel turn', tone: 'ghost' });
  return specs;
}
