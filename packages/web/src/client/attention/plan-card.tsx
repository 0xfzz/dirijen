/**
 * `plan` — the agent proposes a plan and waits for approval.
 *
 * Approve/Reject are `approved`/`rejected`, not option picks: a plan is a yes/no
 * gate, and the option vocabulary exists for asks that round-trip a harness
 * option id. If the adapter does send options anyway, they are shown first and
 * answered as `selected` — never silently ignored.
 *
 * A multi-line `detail` whose lines carry list markers is drawn as a clean
 * numbered step sheet (escaped text nodes only — the plan is untrusted agent
 * text, never markdown HTML), harmonising with `PlanBlockView`.
 */
import { defineSurface } from '@dirijen/web-sdk/ui';
import { splitTextLines } from '../lib/text-lines.ts';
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

const STEP_MARKER_RE = /^\s*(?:\d+[.)]|[-*•])\s+(.*)$/;

/**
 * Split a plan detail into step strings when it reads as a list: at least two
 * lines and at least half of them carry a numbered/bulleted marker. Markers are
 * stripped; the remaining text is rendered as plain text nodes by the caller.
 */
export function parsePlanSteps(detail: string): string[] | null {
  const lines = splitTextLines(detail)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length < 2) return null;
  let marked = 0;
  const steps = lines.map((line) => {
    const match = STEP_MARKER_RE.exec(line);
    if (match?.[1] !== undefined) marked += 1;
    return match?.[1] ?? line;
  });
  return marked >= Math.ceil(lines.length / 2) ? steps : null;
}

function PlanStepList({ steps }: { steps: readonly string[] }) {
  const seen = new Map<string, number>();
  const keyed = steps.map((step) => {
    const occurrence = seen.get(step) ?? 0;
    seen.set(step, occurrence + 1);
    return { step, key: `${step}#${occurrence}` };
  });
  return (
    <ol className="space-y-1.5 rounded-lg bg-muted/35 px-3 py-2">
      {keyed.map(({ step, key }, index) => (
        <li key={key} className="flex items-start gap-2 text-ui-sm">
          <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">{index + 1}.</span>
          <span
            data-untrusted="text"
            className="min-w-0 flex-1 whitespace-pre-wrap text-foreground wrap-anywhere"
          >
            {step}
          </span>
        </li>
      ))}
    </ol>
  );
}

export const PlanCard = defineSurface('attention.card.plan', PlanCardView);

function PlanCardView({ request, gates, answer, busy }: KindCardProps) {
  const specs: DecisionSpec[] = [];
  if (canOffer(gates, 'approved'))
    specs.push({ intent: { kind: 'approved' }, label: 'Approve plan', tone: 'default' });
  if (canOffer(gates, 'rejected'))
    specs.push({ intent: { kind: 'rejected' }, label: 'Reject plan', tone: 'outline' });
  specs.push(...standardDecisions(request));

  const steps = request.detail === undefined ? null : parsePlanSteps(request.detail);

  return (
    <AttentionFrame request={request} hideDetail={steps !== null}>
      {steps === null ? null : <PlanStepList steps={steps} />}
      <OptionList request={request} gates={gates} answer={answer} busy={busy} />
      <AttentionActionFooter request={request} gates={gates} answer={answer} busy={busy} specs={specs} />
      <CardLifecycleFooter request={request} />
    </AttentionFrame>
  );
}
