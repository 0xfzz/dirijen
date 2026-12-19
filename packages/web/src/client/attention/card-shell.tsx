// biome-ignore-all lint/a11y/noNoninteractiveTabindex: scrollable pre regions are keyboard reachable
// biome-ignore-all lint/a11y/useSemanticElements: attention cards use explicit text and frame roles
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

import type { AttentionRequest } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Slot,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  ChatCircleDots,
  FolderLock,
  Gauge,
  Key,
  ListChecks,
  PuzzlePiece,
  ShieldWarning,
  SlidersHorizontal,
  TerminalWindow,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useState } from 'react';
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

type AttentionIconComponent = typeof TerminalWindow;

export interface AttentionKindSpec {
  label: string;
  icon: AttentionIconComponent;
}

/**
 * One declarative table for every kind's glyph and label. The frame, the
 * settled receipt and the inspector "Waiting on you" list all read from here,
 * so a kind can never render with another kind's icon or a raw enum name. An
 * unrecognised (future) kind falls back to `PuzzlePiece` with its own name.
 *
 * Glyphs deliberately carry no per-kind colour: like `ToolCallBlockView`'s
 * kind icons they sit on the neutral ladder (`text-muted-foreground`), and
 * colour is reserved for state — a dangerous permission is the one exception.
 * A rainbow of amber/blue glyphs made benign questions and forms read as
 * warnings and fought the card they were supposed to belong to.
 */
export const ATTENTION_KIND_SPEC: Record<AttentionKind, AttentionKindSpec> = {
  permission: { label: 'Permission', icon: TerminalWindow },
  question: { label: 'Question', icon: ChatCircleDots },
  plan: { label: 'Plan', icon: ListChecks },
  form: { label: 'Form', icon: SlidersHorizontal },
  auth: { label: 'Sign-in', icon: Key },
  trust: { label: 'Trust', icon: FolderLock },
  limit: { label: 'Limit', icon: Gauge },
};

const UNKNOWN_KIND_SPEC: Omit<AttentionKindSpec, 'label'> = {
  icon: PuzzlePiece,
};

export function attentionKindSpec(kind: AttentionKind | string): AttentionKindSpec {
  const known = (ATTENTION_KIND_SPEC as Record<string, AttentionKindSpec>)[kind];
  return known ?? { ...UNKNOWN_KIND_SPEC, label: String(kind) };
}

export const KIND_LABEL: Record<AttentionKind, string> = {
  permission: ATTENTION_KIND_SPEC.permission.label,
  question: ATTENTION_KIND_SPEC.question.label,
  form: ATTENTION_KIND_SPEC.form.label,
  plan: ATTENTION_KIND_SPEC.plan.label,
  auth: ATTENTION_KIND_SPEC.auth.label,
  trust: ATTENTION_KIND_SPEC.trust.label,
  limit: ATTENTION_KIND_SPEC.limit.label,
};

export function kindLabel(kind: AttentionKind | string): string {
  return attentionKindSpec(kind).label;
}

/**
 * The semantic glyph for a kind; a dangerous permission swaps to `ShieldWarning`.
 * Duotone is scoped to these glyphs only — the rest of the app keeps the
 * regular weight. The colour stays on the neutral ladder (state aside), so
 * the duotone fill adds depth without painting each kind a different hue.
 */
export function AttentionKindIcon({
  kind,
  tone = 'default',
  size = 16,
  className,
}: {
  kind: AttentionKind | string;
  tone?: 'default' | 'danger';
  size?: number;
  className?: string;
}) {
  const dangerousPermission = tone === 'danger' && kind === 'permission';
  const Icon = dangerousPermission ? ShieldWarning : attentionKindSpec(kind).icon;
  const accent = dangerousPermission ? 'text-destructive' : 'text-muted-foreground';
  return (
    <Icon size={size} weight="duotone" className={cn('shrink-0', accent, className)} aria-hidden="true" />
  );
}

// --- live clock ----------------------------------------------------------------

/** A ticking `Date.now()`; only polls while `active`, so ordinary cards stay still. */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

/** Live expiry state for a request: ticks only while it carries a deadline. */
export function useExpiryCountdown(request: Pick<AttentionRequest, 'expiresAt'>): {
  now: number;
  remainingMs: number | null;
  expired: boolean;
  seconds: number | null;
} {
  const now = useNow(request.expiresAt !== undefined);
  const remainingMs = request.expiresAt === undefined ? null : request.expiresAt - now;
  const expired = remainingMs !== null && remainingMs <= 0;
  const seconds = remainingMs === null || expired ? null : Math.ceil(remainingMs / 1000);
  return { now, remainingMs, expired, seconds };
}

function formatRemaining(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)}m`;
}

// --- untrusted text ----------------------------------------------------------

/**
 * The only way agent-supplied text reaches the DOM. `children` is a string, so
 * React escapes it as a text node; nothing here can become markup.
 */
export function SafeText({
  id,
  children,
  className,
  mono = false,
}: {
  id?: string | undefined;
  children: string;
  className?: string;
  mono?: boolean;
}) {
  return (
    <div
      id={id}
      data-untrusted="text"
      className={cn(
        'text-ui-sm whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]',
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
        className="group/trig mb-0 inline-flex items-center gap-1 text-ui-2xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
      >
        <CaretRight
          size={11}
          className="shrink-0 opacity-60 transition-transform group-data-[state=open]/trig:rotate-90 touch-or-compact:opacity-60"
          aria-hidden="true"
        />
        <span>Raw harness payload (untrusted)</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <pre
          data-untrusted="text"
          data-no-swipe="true"
          tabIndex={0}
          className="mt-1.5 max-h-48 overflow-auto overscroll-contain rounded-md border border-border bg-background/60 p-2 font-mono text-ui-2xs whitespace-pre-wrap [overflow-wrap:anywhere]"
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
  /**
   * Suppress the frame's own `detail` paragraph when a card renders the same
   * text in a richer form (a plan step list, a monospace trust target).
   */
  hideDetail?: boolean;
  children: ReactNode;
}

/**
 * The live, human-blocking prompt as a cohesive interactive sheet: an elevated
 * card with the same geometry as `ToolCallBlockView`/`PlanBlockView`, a
 * semantic kind glyph (never a blanket warning), and a quiet kind pill. Only
 * auditing history (the settled receipt) is quieter than this — a live ask is
 * the one thing in the thread that must never be mistaken for past text.
 */
export function AttentionFrame({
  request,
  tone = 'default',
  hideDetail = false,
  children,
}: AttentionFrameProps) {
  const dangerous = tone === 'danger';
  const { seconds } = useExpiryCountdown(request);
  const countdownSoon = seconds !== null && seconds < 15;
  const copyText = request.meta?.command ?? request.meta?.path;
  return (
    <div
      data-block="attention"
      data-kind={request.kind}
      data-tone={tone}
      data-attention-id={request.id}
      className={cn(
        'overflow-hidden rounded-xl border bg-card shadow-elev-1',
        dangerous ? 'border-destructive-border' : 'border-border/80',
      )}
    >
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
        <AttentionKindIcon kind={request.kind} tone={tone} />
        <h3 className="min-w-0 flex-1 text-ui-md leading-snug font-semibold text-foreground line-clamp-2">
          {request.title}
        </h3>
        {seconds === null ? null : (
          <Badge
            variant={countdownSoon ? 'warning-subtle' : 'secondary'}
            size="sm"
            className="shrink-0 tabular-nums"
            aria-label={`Expires in ${formatRemaining(seconds)}`}
          >
            {formatRemaining(seconds)}
          </Badge>
        )}
        <Badge variant={dangerous ? 'destructive-subtle' : 'secondary'} size="sm" className="shrink-0">
          {kindLabel(request.kind)}
        </Badge>
      </div>
      <div className="space-y-2.5 px-3.5 pb-3">
        {hideDetail || request.detail === undefined ? null : <SafeText>{request.detail}</SafeText>}
        {request.meta?.command !== undefined ||
        request.meta?.path !== undefined ||
        request.meta?.tool !== undefined ? (
          <div className="space-y-0.5 rounded-lg border border-border/70 bg-code px-2.5 py-2 font-mono text-ui-xs">
            {request.meta.command === undefined ? null : (
              <div className="flex items-start gap-1">
                <div data-untrusted="text" className="min-w-0 flex-1 break-all text-foreground">
                  {request.meta.command}
                </div>
                {copyText === undefined ? null : (
                  <CopyButton text={copyText} label="Copy command" className="shrink-0" />
                )}
              </div>
            )}
            {request.meta.tool !== undefined || request.meta.path !== undefined ? (
              <div className="flex flex-wrap items-center gap-x-3 text-ui-xs text-muted-foreground">
                {request.meta.tool === undefined ? null : (
                  <span data-untrusted="text">{request.meta.tool}</span>
                )}
                {request.meta.path === undefined ? null : (
                  <span data-untrusted="text" className="break-all">
                    {request.meta.path}
                  </span>
                )}
                {request.meta.command === undefined && copyText !== undefined ? (
                  <CopyButton text={copyText} label="Copy path" className="shrink-0" />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {request.native === undefined ? null : <NativeDisclosure native={request.native} />}
        {children}
        <Slot id="attention.card.actions" context={{ request }} />
      </div>
    </div>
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

function isReject(option: AttentionOption): boolean {
  return option.kind === 'reject_once' || option.kind === 'reject_always';
}

/**
 * Only a non-reject option can make a card (or its own button) destructive.
 * A dangerous `Deny` is the *safe* refusal: colouring it solid red would make
 * the refusal shout louder than the approval it protects against.
 */
function isDangerousAffirmative(option: AttentionOption): boolean {
  return option.severity === 'dangerous' && !isReject(option);
}

export function OptionList({
  request,
  gates,
  answer,
  busy,
  showPersistenceCaption = true,
}: KindCardProps & { showPersistenceCaption?: boolean }) {
  const options = request.options ?? [];
  const offered = options.filter((option) => optionOffered(option, gates));
  const remembered = offered.some(
    (option) => option.kind === 'allow_always' || option.kind === 'allow_session',
  );
  const firstPrimaryIndex = offered.findIndex((option) => !isReject(option));
  const rich = offered.length > 4 || offered.some((option) => option.detail !== undefined);

  if (options.length === 0) return null;

  const persistenceCaption = !showPersistenceCaption ? null : remembered ? (
    <p className="text-ui-xs text-muted-foreground">{persistenceExplanation(gates.persistence)}</p>
  ) : !gates.canRemember && options.some((option) => option.kind === 'allow_always') ? (
    <p className="text-ui-xs text-muted-foreground">{persistenceExplanation('none')}</p>
  ) : null;

  if (!rich) {
    return (
      <div className="space-y-1.5 pt-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {offered.map((option, index) => {
            const reject = isReject(option);
            const variant = reject
              ? 'outline'
              : isDangerousAffirmative(option)
                ? 'destructive'
                : index === firstPrimaryIndex
                  ? 'default'
                  : 'outline';
            return (
              <Button
                key={option.id}
                type="button"
                variant={variant}
                size="sm"
                disabled={busy}
                data-severity={option.severity ?? 'normal'}
                className="h-auto max-w-full whitespace-normal text-left touch-or-compact:min-h-10"
                onClick={() => answer({ kind: 'option', optionId: option.id })}
              >
                <span className="font-medium">{optionControlLabel(option, gates)}</span>
              </Button>
            );
          })}
        </div>
        {persistenceCaption}
      </div>
    );
  }

  return (
    <div className="space-y-1.5 pt-1">
      <div className="flex flex-col gap-1.5">
        {offered.map((option) => {
          const reject = isReject(option);
          const variant = reject ? 'outline' : isDangerousAffirmative(option) ? 'destructive' : 'outline';
          const destructive = variant === 'destructive';
          return (
            <Button
              key={option.id}
              type="button"
              variant={variant}
              size="sm"
              disabled={busy}
              data-severity={option.severity ?? 'normal'}
              className={cn(
                'h-auto w-full flex-col items-start justify-start gap-0.5 px-3 py-2 text-left whitespace-normal touch-or-compact:min-h-10',
                destructive
                  ? 'border-button-destructive bg-button-destructive text-button-destructive-foreground hover:bg-button-destructive-hover'
                  : 'border-control-border bg-control hover:border-control-border-hover hover:bg-control-hover',
              )}
              onClick={() => answer({ kind: 'option', optionId: option.id })}
            >
              <span className="w-full text-left font-medium">{optionControlLabel(option, gates)}</span>
              {option.detail === undefined ? null : (
                <span
                  data-untrusted="text"
                  className={cn(
                    'w-full text-left text-ui-xs whitespace-pre-wrap [overflow-wrap:anywhere]',
                    destructive ? 'text-button-destructive-foreground/85' : 'text-muted-foreground',
                  )}
                >
                  {option.detail}
                </span>
              )}
            </Button>
          );
        })}
      </div>
      {persistenceCaption}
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

// --- lifecycle notes ---------------------------------------------------------

/**
 * `behaviour` is a fact about the harness, not a preference: `turn-ending` means
 * the agent already finished and the answer is the *next* turn, so the wording
 * must not promise that the current turn resumes.
 */
export function BehaviourNote({ request }: { request: AttentionRequest }) {
  if (request.behaviour === 'turn-ending') {
    return (
      <p className="text-ui-2xs text-foreground">
        The agent has finished this turn.{' '}
        <strong className="font-medium">Your answer starts the next turn</strong> — it does not resume this
        one.
      </p>
    );
  }
  return (
    <p className="text-ui-2xs text-muted-foreground">
      The turn is paused here. Your answer resumes it in place.
    </p>
  );
}

/**
 * The no-hang guarantee (ch. 9 §9.3, PLAN §8): an unanswered request denies by
 * default and the turn has a bounded timeout, so waiting can never wedge a turn.
 */
export function NoAnswerNote({ request }: { request: AttentionRequest }) {
  return (
    <p className="text-ui-2xs text-muted-foreground">
      If nobody answers, this is <strong className="font-medium text-foreground">denied by default</strong> —
      the turn's timeout bounds the wait, so it never hangs.
      {request.canDefer ? ' You can also defer — the turn carries on without a decision.' : ''}
    </p>
  );
}

/** Expiry, stated honestly: a past `expiresAt` reads as expired, not pending. */
export function ExpiryNote({ request }: { request: AttentionRequest; now?: number }) {
  const { expired, seconds } = useExpiryCountdown(request);
  if (request.expiresAt === undefined) return null;
  if (expired) {
    return (
      <p className="text-ui-2xs text-destructive">
        This request expired before it was answered — it is denied by default.
      </p>
    );
  }
  if (seconds === null) return null;
  return (
    <p className={cn('text-ui-2xs', seconds < 15 ? 'font-medium text-warning' : 'text-muted-foreground')}>
      Expires in {formatRemaining(seconds)}.
    </p>
  );
}

/** Has the request's own deadline passed? Used to stop offering buttons. */
export function isExpired(request: AttentionRequest, now: number): boolean {
  return request.expiresAt !== undefined && request.expiresAt <= now;
}

/**
 * Exception-only lifecycle metadata. Resuming in place and denying-by-default
 * are the natural expectations of an inline prompt, so they are not repeated
 * on every card. This renders only when the lifecycle is *exceptional*:
 * answering starts the next turn, or a deadline is (nearly) running out.
 * The countdown ticks live via `useExpiryCountdown`.
 */
export function CardLifecycleFooter({ request }: { request: AttentionRequest; now?: number }) {
  const { expired, seconds } = useExpiryCountdown(request);
  const turnEnding = request.behaviour === 'turn-ending';
  if (!turnEnding && request.expiresAt === undefined) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      {turnEnding ? (
        <Badge variant="info-subtle" size="sm">
          Starts next turn
        </Badge>
      ) : null}
      {expired ? (
        <span className="text-ui-2xs font-medium text-destructive">Expired — denied by default</span>
      ) : seconds === null ? null : (
        <span
          className={cn(
            'text-ui-2xs tabular-nums',
            seconds < 15 ? 'font-medium text-warning' : 'text-muted-foreground',
          )}
        >
          Expires in {formatRemaining(seconds)}
        </span>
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
      <p className="text-ui-2xs text-foreground">
        This harness has no structured ask/answer channel
        {gates.known ? ' (adapter.attention.structured is false)' : ''}, so this is shown for information only
        — there is nothing here to answer.
      </p>
      <ExpiryNote request={request} now={Date.now()} />
    </AttentionFrame>
  );
}

/** Gate helper shared by the dispatcher and any card that needs the full set. */
export function gatesFrom(capabilities: Parameters<typeof gatesFor>[0]): AttentionGates {
  return gatesFor(capabilities);
}
