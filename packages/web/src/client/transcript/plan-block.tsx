import { Check, Circle, DotOutline, ListChecks } from '@phosphor-icons/react';
import type { Block } from '../../shared/api.ts';

type PlanBlock = Extract<Block, { type: 'plan' }>;
type PlanStep = PlanBlock['steps'][number];

function StepIcon({ status }: { status: PlanStep['status'] }) {
  switch (status) {
    case 'completed':
      return <Check size={13} weight="bold" aria-hidden="true" className="text-positive" />;
    case 'in_progress':
      return <DotOutline size={13} weight="bold" aria-hidden="true" className="text-info" />;
    default:
      return <Circle size={13} aria-hidden="true" className="text-muted-foreground" />;
  }
}

/** A plan the agent published. Steps are text; status is decoration only. */
export function PlanBlockView({ block }: { block: PlanBlock }) {
  return (
    <div data-block="plan" className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex items-center gap-2 text-ui-sm font-medium">
        <ListChecks size={14} aria-hidden="true" className="text-muted-foreground" />
        {block.title ?? 'Plan'}
      </div>
      <ol className="space-y-1">
        {block.steps.map((step, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: plan steps are positional (core's PlanStep carries no id) and only ever append
          <li key={index} className="flex items-start gap-2 text-ui-sm">
            <span className="mt-0.5 shrink-0">
              <StepIcon status={step.status} />
            </span>
            <span
              className={
                step.status === 'completed' ? 'text-muted-foreground line-through' : 'text-foreground'
              }
            >
              {step.title}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
