// biome-ignore-all lint/a11y/noNoninteractiveTabindex: scrollable pre regions are keyboard reachable
// biome-ignore-all lint/a11y/useSemanticElements: attention cards use explicit text and frame roles
/**
 * The chrome every attention card shares: the frame, the untrusted-text
 * renderer, and the kind vocabulary. Option lists, decision controls, and
 * lifecycle notes live in cohesive shell modules and are re-exported here so
 * card imports keep one canonical surface.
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
import type { ReactNode } from 'react';
import { useExpiryCountdown, useNow } from '../thread/use-now.ts';
import { AttentionClockProvider, useAttentionCountdown } from './clock.tsx';

export { useExpiryCountdown, useNow };

import type { AttentionGates } from './capabilities.ts';
import type { AttentionKind } from './contract.ts';
import { formatRemaining } from './shell/format.ts';
import { ExpiryNote } from './shell/lifecycle.tsx';

export {
  AttentionActionFooter,
  DecisionControls,
  type DecisionSpec,
  standardDecisions,
} from './shell/decisions.tsx';
export {
  BehaviourNote,
  CardLifecycleFooter,
  ExpiryNote,
  gatesFrom,
  isExpired,
  NoAnswerNote,
} from './shell/lifecycle.tsx';
export { OptionList, optionControlLabel, optionOffered } from './shell/options.tsx';
export type { KindCardProps } from './shell/types.ts';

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
        'text-ui-sm whitespace-pre-wrap text-muted-foreground wrap-anywhere',
        mono ? 'type-identifier' : '',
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
    <Collapsible className="text-ui-xs text-muted-foreground">
      <CollapsibleTrigger
        variant="subtle"
        className="group/trig mb-0 inline-flex items-center gap-1 text-ui-xs font-medium text-muted-foreground hover:text-foreground touch-or-compact:min-h-11"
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
          className="mt-1.5 max-h-48 overflow-auto overscroll-contain rounded-md bg-background/60 p-2 type-code whitespace-pre-wrap wrap-anywhere"
        >
          {text}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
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
export function AttentionFrame(props: AttentionFrameProps) {
  return (
    <AttentionClockProvider expiresAt={props.request.expiresAt}>
      <AttentionFrameBody {...props} />
    </AttentionClockProvider>
  );
}

function AttentionFrameBody({
  request,
  tone = 'default',
  hideDetail = false,
  children,
}: AttentionFrameProps) {
  const dangerous = tone === 'danger';
  const { seconds } = useAttentionCountdown(request.expiresAt);
  const countdownSoon = seconds !== null && seconds < 15;
  const copyText = request.meta?.command ?? request.meta?.path;
  return (
    <div
      role="status"
      aria-live="polite"
      data-block="attention"
      data-kind={request.kind}
      data-tone={tone}
      data-attention-id={request.id}
      className={cn(
        'overflow-hidden rounded-xl border bg-card',
        dangerous ? 'border-destructive-border' : 'border-border',
      )}
    >
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
        <AttentionKindIcon kind={request.kind} tone={tone} />
        <h3 className="min-w-0 flex-1 type-body text-foreground line-clamp-2">{request.title}</h3>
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
          <div className="space-y-0.5 rounded-lg bg-code px-2.5 py-2 type-code">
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
      <p className="text-ui-xs text-foreground">
        This harness has no structured ask/answer channel
        {gates.known ? ' (adapter.attention.structured is false)' : ''}, so this is shown for information only
        — there is nothing here to answer.
      </p>
      <ExpiryNote request={request} />
    </AttentionFrame>
  );
}
