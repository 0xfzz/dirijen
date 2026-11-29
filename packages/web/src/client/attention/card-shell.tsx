/**
 * The chrome every attention card shares: the frame, the untrusted-text
 * renderer, the option list, the decision controls, and the lifecycle notes
 * (behaviour, expiry, no-answer guarantee, persistence).
 *
 * **Everything here is presentation of untrusted data.** `title`, `detail`, an
 * option's `detail`, a question's `prompt`/`header`, `meta.*` and `native` all
 * originate in an agent or a harness. They are rendered as React text nodes —
 * never `dangerouslySetInnerHTML`, never parsed as markdown — so a payload that
 * looks like HTML or markdown reads as the literal characters the agent sent.
 */

import {
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  ClipboardText,
  ClockCountdown,
  Gauge,
  Handshake,
  Info,
  ListChecks,
  Question,
  ShieldCheck,
  SignIn,
  Warning,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Card, CardContent, CardHeader } from '@/components/ui/card.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import { cn } from '@/lib/utils.ts';
import type { AttentionRequest } from '../../shared/api.ts';
import {
  type AttentionGates,
  alwaysAllowLabel,
  canOffer,
  gatesFor,
  persistenceExplanation,
} from './capabilities.ts';
import type { AttentionKind, AttentionOption } from './contract.ts';
import { type AnswerIntent, intentOutcome } from './encoding.ts';

// --- kind vocabulary ---------------------------------------------------------

export const KIND_LABEL: Record<AttentionKind, string> = {
  permission: 'Permission',
  question: 'Question',
  form: 'Form',
  plan: 'Plan',
  auth: 'Sign-in',
  trust: 'Trust',
  limit: 'Limit',
};

export function kindLabel(kind: AttentionKind | string): string {
  return (KIND_LABEL as Record<string, string>)[kind] ?? String(kind);
}

function KindIcon({ kind, size = 15 }: { kind: string; size?: number }) {
  const props = { size, 'aria-hidden': true as const, className: 'shrink-0' };
  switch (kind) {
    case 'permission':
      return <ShieldCheck {...props} />;
    case 'question':
      return <Question {...props} />;
    case 'form':
      return <ClipboardText {...props} />;
    case 'plan':
      return <ListChecks {...props} />;
    case 'auth':
      return <SignIn {...props} />;
    case 'trust':
      return <Handshake {...props} />;
    case 'limit':
      return <Gauge {...props} />;
    default:
      return <Warning {...props} />;
  }
}

// --- untrusted text ----------------------------------------------------------

/**
 * The only way agent-supplied text reaches the DOM. `children` is a string, so
 * React escapes it as a text node; nothing here can become markup.
 */
export function SafeText({
  children,
  className,
  mono = false,
}: {
  children: string;
  className?: string;
  mono?: boolean;
}) {
  return (
    <div
      data-untrusted="text"
      className={cn(
        'text-ui-sm whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]',
        mono ? 'font-mono text-ui-xs' : '',
        className,
      )}
    >
      {children}
    </div>
  );
}

// --- the frame ---------------------------------------------------------------

/**
 * The raw provider payload, shown only on demand and **as text**.
 *
 * `native` is anything a harness chose to send; core never parses it, so neither
 * does the UI. Stringifying it into a text node is the only safe rendering — it
 * cannot become markup, and a person can still inspect it when debugging a
 * request that makes no sense.
 */
function NativeDisclosure({ native }: { native: unknown }) {
  let text: string;
  try {
    text = JSON.stringify(native, null, 2) ?? String(native);
  } catch {
    text = String(native);
  }
  return (
    <Collapsible className="text-ui-2xs text-muted-foreground">
      <CollapsibleTrigger
        variant="subtle"
        className="mb-0 inline-flex items-center gap-1 text-ui-2xs font-medium text-muted-foreground hover:text-foreground"
      >
        <CaretRight size={11} aria-hidden="true" className="[[data-state=open]_&]:hidden" />
        <CaretDown size={11} aria-hidden="true" className="hidden [[data-state=open]_&]:inline" />
        Raw harness payload (untrusted)
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre
          data-untrusted="text"
          className="mt-1.5 max-h-48 overflow-auto rounded-md border border-border bg-background/60 p-2 font-mono text-ui-2xs whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
        >
          {text}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}

export interface KindCardProps {
  request: AttentionRequest;
  gates: AttentionGates;
  answer: (intent: AnswerIntent) => void;
  busy: boolean;
}

interface AttentionFrameProps {
  request: AttentionRequest;
  /** `danger` tints the whole card for a request that is a hard stop. */
  tone?: 'default' | 'danger';
  children: ReactNode;
}

/** The bordered card in the thread: kind, title, untrusted detail, then actions. */
export function AttentionFrame({ request, tone = 'default', children }: AttentionFrameProps) {
  const dangerous = tone === 'danger';
  return (
    <Card
      data-block="attention"
      data-kind={request.kind}
      className={cn(
        'gap-0 overflow-hidden py-0',
        dangerous ? 'border-destructive/50 bg-danger-soft' : 'border-warning/50 bg-status-warning-soft',
      )}
    >
      <CardHeader className="gap-1.5 p-3 pb-2">
        <div className="flex items-center gap-2">
          <span className={cn('shrink-0', dangerous ? 'text-destructive' : 'text-warning')}>
            <KindIcon kind={request.kind} />
          </span>
          <h3 className="min-w-0 flex-1 truncate text-ui-lg font-medium text-foreground">{request.title}</h3>
          <Badge variant={dangerous ? 'destructive-subtle' : 'warning-subtle'} className="shrink-0">
            {kindLabel(request.kind)}
          </Badge>
        </div>
        {request.detail === undefined ? null : <SafeText>{request.detail}</SafeText>}
        {request.meta?.command !== undefined ||
        request.meta?.path !== undefined ||
        request.meta?.tool !== undefined ? (
          <div className="space-y-0.5 rounded-md border border-border/60 bg-background/70 px-2.5 py-1.5 font-mono text-ui-xs">
            {request.meta.command === undefined ? null : (
              <div data-untrusted="text" className="break-all text-foreground">
                {request.meta.command}
              </div>
            )}
            {request.meta.tool !== undefined || request.meta.path !== undefined ? (
              <div className="flex flex-wrap gap-x-3 text-ui-2xs text-muted-foreground">
                {request.meta.tool === undefined ? null : (
                  <span data-untrusted="text">{request.meta.tool}</span>
                )}
                {request.meta.path === undefined ? null : (
                  <span data-untrusted="text">{request.meta.path}</span>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
        {request.native === undefined ? null : <NativeDisclosure native={request.native} />}
      </CardHeader>
      <CardContent className="space-y-2.5 p-3 pt-0">{children}</CardContent>
    </Card>
  );
}

// --- options -----------------------------------------------------------------

/** Should this option be drawn at all, given persistence? */
export function optionOffered(option: AttentionOption, gates: AttentionGates): boolean {
  // `allow_always` is a promise to remember. If the harness remembers nothing,
  // offering it would be a control that lies — so it is not offered (§9.2.2).
  if (option.kind === 'allow_always' && !gates.canRemember) return false;
  return canOffer(gates, 'selected');
}

/** The label to draw: persistence decides how an "always allow" is worded. */
export function optionControlLabel(option: AttentionOption, gates: AttentionGates): string {
  if (option.kind === 'allow_always' && gates.canRemember) {
    return alwaysAllowLabel(gates.persistence);
  }
  if (option.kind === 'allow_session') return 'Allow for this session';
  return option.label;
}

function isDangerous(option: AttentionOption): boolean {
  return option.severity === 'dangerous';
}

function isReject(option: AttentionOption): boolean {
  return option.kind === 'reject_once' || option.kind === 'reject_always';
}

export function OptionList({ request, gates, answer, busy }: KindCardProps) {
  const options = request.options ?? [];
  const offered = options.filter((option) => optionOffered(option, gates));
  const remembered = offered.some(
    (option) => option.kind === 'allow_always' || option.kind === 'allow_session',
  );

  if (options.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {offered.map((option) => {
          const dangerous = isDangerous(option);
          const reject = isReject(option);
          return (
            <Button
              key={option.id}
              type="button"
              size="sm"
              variant={dangerous ? 'destructive' : reject ? 'outline' : 'default'}
              disabled={busy}
              data-severity={option.severity ?? 'normal'}
              className={cn(
                'h-auto min-h-8 max-w-full flex-col items-start gap-0.5 py-1.5 text-left whitespace-normal',
                dangerous ? 'ring-1 ring-destructive/40' : '',
              )}
              onClick={() => answer({ kind: 'option', optionId: option.id })}
            >
              <span className="flex items-center gap-1.5 font-medium">
                {dangerous ? <Warning size={12} weight="bold" aria-hidden="true" /> : null}
                {optionControlLabel(option, gates)}
              </span>
              {option.detail === undefined ? null : (
                <span
                  data-untrusted="text"
                  className={cn(
                    'font-normal whitespace-pre-wrap break-words [overflow-wrap:anywhere]',
                    dangerous ? 'text-destructive-foreground/90' : 'text-muted-foreground',
                  )}
                >
                  {option.detail}
                </span>
              )}
            </Button>
          );
        })}
      </div>
      {remembered ? (
        <p className="text-ui-2xs text-muted-foreground">{persistenceExplanation(gates.persistence)}</p>
      ) : null}
      {!gates.canRemember && options.some((option) => option.kind === 'allow_always') ? (
        <p className="text-ui-2xs text-muted-foreground">{persistenceExplanation('none')}</p>
      ) : null}
    </div>
  );
}

// --- decision controls -------------------------------------------------------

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
 * The footer of buttons that are not a flat option: approve/reject/cancel/defer.
 *
 * Each is gated twice — by the adapter's `outcomes` and, for `deferred`, by
 * `request.canDefer`. A control whose outcome the harness does not accept is not
 * drawn, because pressing it would only ever return `not_supported`.
 */
export function DecisionControls({
  request,
  gates,
  specs,
  answer,
  busy,
}: KindCardProps & { specs: readonly DecisionSpec[] }) {
  const offered = specs.filter((spec) => {
    const type = intentOutcome(spec.intent);
    if (type === 'deferred' && !request.canDefer) return false;
    return canOffer(gates, type);
  });

  if (offered.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {offered.map((spec) => {
        const dangerous = spec.tone === 'dangerous';
        return (
          <Button
            key={`${intentOutcome(spec.intent)}:${spec.label}`}
            type="button"
            size="sm"
            variant={decisionVariant(spec.tone)}
            disabled={busy}
            onClick={() => answer(spec.intent)}
          >
            {dangerous ? <Warning size={12} weight="bold" aria-hidden="true" /> : null}
            {spec.label}
          </Button>
        );
      })}
    </div>
  );
}

/** The common trailing decisions every kind can offer, gated downstream. */
export function standardDecisions(request: AttentionRequest): DecisionSpec[] {
  const specs: DecisionSpec[] = [];
  if (request.canDefer) specs.push({ intent: { kind: 'deferred' }, label: 'Decide later', tone: 'ghost' });
  specs.push({ intent: { kind: 'cancelled' }, label: 'Cancel turn', tone: 'ghost' });
  return specs;
}

// --- lifecycle notes ---------------------------------------------------------

/**
 * `behaviour` is a fact about the harness, not a preference: `turn-ending` means
 * the agent already finished and the answer is the *next* turn, so the wording
 * must not promise that the current turn resumes.
 */
export function BehaviourNote({ request }: { request: AttentionRequest }) {
  if (request.behaviour === 'turn-ending') {
    return (
      <p className="flex items-start gap-1.5 text-ui-2xs text-foreground">
        <ArrowSquareOut size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-warning" />
        <span>
          The agent has finished this turn.{' '}
          <strong className="font-medium">Your answer starts the next turn</strong> — it does not resume this
          one.
        </span>
      </p>
    );
  }
  return (
    <p className="flex items-start gap-1.5 text-ui-2xs text-muted-foreground">
      <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>The turn is paused here. Your answer resumes it in place.</span>
    </p>
  );
}

/**
 * The no-hang guarantee (ch. 9 §9.3, PLAN §8): an unanswered request denies by
 * default and the turn has a bounded timeout, so waiting can never wedge a turn.
 */
export function NoAnswerNote({ request }: { request: AttentionRequest }) {
  return (
    <p className="flex items-start gap-1.5 text-ui-2xs text-muted-foreground">
      <ClockCountdown size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>
        If nobody answers, this is <strong className="font-medium text-foreground">denied by default</strong>{' '}
        — the turn's timeout bounds the wait, so it never hangs.
        {request.canDefer ? ' You can also defer — the turn carries on without a decision.' : ''}
      </span>
    </p>
  );
}

/** Expiry, stated honestly: a past `expiresAt` reads as expired, not pending. */
export function ExpiryNote({ request, now }: { request: AttentionRequest; now: number }) {
  if (request.expiresAt === undefined) return null;
  const remainingMs = request.expiresAt - now;
  if (remainingMs <= 0) {
    return (
      <p className="flex items-start gap-1.5 text-ui-2xs text-destructive">
        <Warning size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>This request expired before it was answered — it is denied by default.</span>
      </p>
    );
  }
  const seconds = Math.ceil(remainingMs / 1000);
  return (
    <p className="flex items-start gap-1.5 text-ui-2xs text-muted-foreground">
      <ClockCountdown size={12} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>Expires in {seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`}.</span>
    </p>
  );
}

/** Has the request's own deadline passed? Used to stop offering buttons. */
export function isExpired(request: AttentionRequest, now: number): boolean {
  return request.expiresAt !== undefined && request.expiresAt <= now;
}

/**
 * Compact one-line lifecycle footer replacing three stacked footnote paragraphs.
 * Keeps `turn-ending` prominent when answering starts a new turn.
 */
export function CardLifecycleFooter({ request, now }: { request: AttentionRequest; now: number }) {
  const remainingMs = request.expiresAt === undefined ? null : request.expiresAt - now;
  const expired = remainingMs !== null && remainingMs <= 0;
  const seconds = remainingMs === null || expired ? null : Math.ceil(remainingMs / 1000);
  const expiryText = expired
    ? 'Expired — denied by default'
    : seconds === null
      ? null
      : `Expires in ${seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`}`;

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-border/40 pt-2 text-ui-2xs text-muted-foreground">
      {request.behaviour === 'turn-ending' ? (
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          <ArrowSquareOut size={11} aria-hidden="true" className="text-warning" />
          Starts next turn
        </span>
      ) : (
        <span>Resumes in place</span>
      )}
      <span aria-hidden="true">·</span>
      <span>Denies if unanswered</span>
      {expiryText === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <span className={expired ? 'font-medium text-destructive' : ''}>{expiryText}</span>
        </>
      )}
    </div>
  );
}

/**
 * When the adapter has no real ask/answer channel (§9.3), the ask is still shown
 * — as information. No answer controls are drawn, because none could be
 * delivered back to the harness.
 */
export function InformationOnlyCard({
  request,
  gates,
}: {
  request: AttentionRequest;
  gates: AttentionGates;
}) {
  const options = request.options ?? [];
  return (
    <AttentionFrame request={request}>
      {options.length === 0 ? null : (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Badge key={option.id} variant="outline">
              {option.label}
            </Badge>
          ))}
        </div>
      )}
      <p className="flex items-start gap-1.5 text-ui-2xs text-foreground">
        <Info size={12} aria-hidden="true" className="mt-0.5 shrink-0 text-warning" />
        <span>
          This harness has no structured ask/answer channel
          {gates.known ? ' (adapter.attention.structured is false)' : ''}, so this is shown for information
          only — there is nothing here to answer.
        </span>
      </p>
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}

/** Gate helper shared by the dispatcher and any card that needs the full set. */
export function gatesFrom(capabilities: Parameters<typeof gatesFor>[0]): AttentionGates {
  return gatesFor(capabilities);
}
