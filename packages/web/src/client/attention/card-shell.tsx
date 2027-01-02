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
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  CopyButton,
  Sheet,
  SheetBody,
  SheetClose,
  SheetHeader,
  SheetTitle,
  Slot,
  Spinner,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  ChatCircleDots,
  FolderLock,
  Gauge,
  Info,
  Key,
  ListChecks,
  PuzzlePiece,
  ShieldWarning,
  SlidersHorizontal,
  Terminal,
  TerminalWindow,
} from '@phosphor-icons/react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { useExpiryCountdown, useNow } from '../thread/use-now.ts';
import { AttentionClockProvider, AttentionCountdownBadgeContext, useAttentionCountdown } from './clock.tsx';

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

export function attentionKindSpec(kind: AttentionKind | (string & {})): AttentionKindSpec {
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

export function kindLabel(kind: AttentionKind | (string & {})): string {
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
  kind: AttentionKind | (string & {});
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

/** Shown in place of the footnote while an answer is in flight. */
const BUSY_NOTE = 'Controls are disabled so the request is not answered twice.';

/**
 * True while the dispatcher is sending an answer. Read by the frame so every
 * card shows the submitting state without threading `busy` through its own props.
 */
export const AttentionBusyContext = createContext(false);

/** The header tag: a neutral kind/state label, a danger state, or a plain warning line. */
export interface AttentionStatus {
  label: string;
  tone: 'neutral' | 'danger' | 'warning';
}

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

/**
 * The command or path being acted on, in the design's command block: a quiet
 * surface with a terminal glyph and a copy control. Tool and path sit below.
 */
function AttentionCommandMeta({ request }: { request: AttentionRequest }) {
  const meta: NonNullable<AttentionRequest['meta']> = request.meta ?? {};
  if (meta.command === undefined && meta.path === undefined && meta.tool === undefined) {
    return null;
  }
  const copyText = meta.command ?? meta.path;
  return (
    <div className="space-y-1 rounded-ui-md border border-border-subtle bg-surface-subtle px-3 py-2">
      {meta.command === undefined ? null : (
        <div className="flex items-start gap-2">
          <Terminal size={13} className="mt-1 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div data-untrusted="text" className="min-w-0 flex-1 break-all type-code text-foreground">
            {meta.command}
          </div>
          {copyText === undefined ? null : (
            <CopyButton
              text={copyText}
              label="Copy command"
              className="shrink-0 touch-or-compact:h-8 touch-hit-area"
            />
          )}
        </div>
      )}
      {meta.tool !== undefined || meta.path !== undefined ? (
        <div className="flex flex-wrap items-center gap-x-3 text-ui-xs text-muted-foreground">
          {meta.tool === undefined ? null : <span data-untrusted="text">{meta.tool}</span>}
          {meta.path === undefined ? null : (
            <span data-untrusted="text" className="break-all">
              {meta.path}
            </span>
          )}
          {meta.command === undefined && copyText !== undefined ? (
            <CopyButton
              text={copyText}
              label="Copy path"
              className="shrink-0 touch-or-compact:h-8 touch-hit-area"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

interface AttentionFrameProps {
  request: AttentionRequest;
  /** `danger` tints the header tag and makes the frame an alert for a hard stop. */
  tone?: 'default' | 'danger';
  /**
   * Suppress the frame's own `detail` paragraph when a card renders the same
   * text in a richer form (a plan step list, a monospace trust target).
   */
  hideDetail?: boolean;
  /** The state glyph. Defaults to the kind glyph, coloured by `tone`. */
  glyph?: ReactNode;
  /** The header tag. Defaults to the kind label (or a danger tag for a danger tone). */
  status?: AttentionStatus;
  /** One line under the actions. The busy note replaces it while submitting. */
  footnote?: ReactNode;
  children?: ReactNode;
}

/**
 * The live, human-blocking prompt as one card: a title row (state glyph, title,
 * status tag), the detail, the command block, the actions, and a footnote. A
 * live ask is the one thing in the thread that must never be mistaken for past
 * text, so it keeps the elevated card; the settled receipt is the quiet line.
 */
export function AttentionFrame(props: AttentionFrameProps) {
  return (
    <AttentionClockProvider expiresAt={props.request.expiresAt}>
      <AttentionFrameBody {...props} />
    </AttentionClockProvider>
  );
}

function AttentionStatusTag({ status }: { status: AttentionStatus }) {
  if (status.tone === 'warning') {
    return <span className="shrink-0 text-ui-xs font-medium text-warning">{status.label}</span>;
  }
  return (
    <Badge
      variant={status.tone === 'danger' ? 'destructive-subtle' : 'secondary'}
      size="sm"
      className="shrink-0"
    >
      {status.label}
    </Badge>
  );
}

function AttentionFrameBody({
  request,
  tone = 'default',
  hideDetail = false,
  glyph,
  status,
  footnote,
  children,
}: AttentionFrameProps) {
  const touchOrCompact = useTouchOrCompact();
  const [sheetOpen, setSheetOpen] = useState(false);
  const busy = useContext(AttentionBusyContext);
  const dangerous = tone === 'danger';
  const { seconds } = useAttentionCountdown(request.expiresAt);
  const countdown =
    seconds === null ? null : (
      <Badge
        variant={seconds < 15 ? 'warning-subtle' : 'outline'}
        size="sm"
        className="shrink-0 tabular-nums"
        aria-label={`Expires in ${formatRemaining(seconds)}`}
      >
        {formatRemaining(seconds)}
      </Badge>
    );
  // The countdown only earns a place in the title row once it is running out;
  // before that the card's lifecycle footer already states the deadline.
  const countdownSoon = seconds !== null && seconds < 15 ? countdown : null;
  // The sheet always shows its countdown; the card shows one only when it is running out.
  const countdownBadgeShown = touchOrCompact ? countdown !== null : countdownSoon !== null;

  const headGlyph = busy ? (
    <Spinner size={15} weight="duotone" tone="warning" className="shrink-0" />
  ) : (
    (glyph ?? <AttentionKindIcon kind={request.kind} tone={tone} />)
  );
  const resolvedStatus: AttentionStatus = busy
    ? { label: 'Submitting…', tone: 'warning' }
    : (status ?? { label: kindLabel(request.kind), tone: dangerous ? 'danger' : 'neutral' });
  const note = busy ? BUSY_NOTE : footnote;

  const header = (
    <div className="flex items-center gap-2">
      {headGlyph}
      <h3 className="min-w-0 flex-1 text-ui-sm font-semibold text-foreground line-clamp-2">
        {request.title}
      </h3>
      {countdownSoon}
      <AttentionStatusTag status={resolvedStatus} />
    </div>
  );

  const details = (
    <AttentionCountdownBadgeContext.Provider value={countdownBadgeShown}>
      {hideDetail || request.detail === undefined ? null : (
        <SafeText className="text-ui-xs">{request.detail}</SafeText>
      )}
      <AttentionCommandMeta request={request} />
      {children}
      <Slot id="attention.card.actions" context={{ request }} />
      {note === undefined ? null : <p className="type-caption text-muted-foreground">{note}</p>}
      {request.native === undefined ? null : <NativeDisclosure native={request.native} />}
    </AttentionCountdownBadgeContext.Provider>
  );

  if (touchOrCompact) {
    return (
      <div
        role={dangerous ? 'alert' : 'status'}
        aria-live={dangerous ? 'assertive' : 'polite'}
        data-block="attention"
        data-kind={request.kind}
        data-tone={tone}
        data-attention-id={request.id}
        className="overflow-hidden rounded-ui-xl border bg-card"
      >
        <div className="flex flex-col gap-3 px-4 pt-3">{header}</div>
        <div className="flex flex-col gap-3 px-4 pt-2.5 pb-3">
          {request.meta?.command !== undefined || (!hideDetail && request.detail !== undefined) ? (
            <AttentionCommandMeta request={request} />
          ) : null}
          <Button
            type="button"
            variant={dangerous ? 'destructive' : 'default'}
            size="sm"
            responsiveTouch
            data-ui="attention-sheet-trigger"
            onClick={() => setSheetOpen(true)}
            className="w-full"
          >
            Review &amp; respond
          </Button>
        </div>
        <Sheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          side="bottom"
          size="content"
          aria-label={request.title}
        >
          <SheetHeader variant="plain">
            <div className="-mb-1 flex w-full items-center justify-between gap-2">
              {headGlyph}
              <SheetTitle className="type-settings-title">{request.title}</SheetTitle>
              {countdown}
              <SheetClose label="Close approval sheet" onClick={() => setSheetOpen(false)} />
            </div>
          </SheetHeader>
          <SheetBody className="flex flex-col gap-3 pt-1">
            <div className="flex items-center justify-between gap-2">
              <AttentionStatusTag status={resolvedStatus} />
            </div>
            {details}
          </SheetBody>
        </Sheet>
      </div>
    );
  }

  return (
    <div
      role={dangerous ? 'alert' : 'status'}
      aria-live={dangerous ? 'assertive' : 'polite'}
      data-block="attention"
      data-kind={request.kind}
      data-tone={tone}
      data-attention-id={request.id}
      data-busy={busy ? 'true' : undefined}
      className="overflow-hidden rounded-ui-xl border bg-card"
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        {header}
        {details}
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
    <AttentionFrame
      request={request}
      glyph={
        <Info size={15} className="shrink-0 text-muted-foreground" weight="duotone" aria-hidden="true" />
      }
      status={{ label: 'Information only', tone: 'neutral' }}
      footnote="For your information. No reply needed."
    >
      {options.length === 0 ? null : (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Badge key={option.id} variant="outline">
              {option.label}
            </Badge>
          ))}
        </div>
      )}
      <p className="type-caption text-foreground">
        {gates.known
          ? 'This harness does not support interactive replies, so this is shown for information only — there is nothing here to answer.'
          : 'Interactive replies are unavailable for this harness, so this is shown for information only — there is nothing here to answer.'}
      </p>
      <ExpiryNote request={request} />
    </AttentionFrame>
  );
}
