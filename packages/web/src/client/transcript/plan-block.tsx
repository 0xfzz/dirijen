import type { Block } from '@dirijen/web-sdk';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check, Circle, CircleNotch } from '@phosphor-icons/react';
import { TranscriptBlockCard } from './transcript-block-card.tsx';

type PlanBlock = Extract<Block, { type: 'plan' }>;
type PlanStep = PlanBlock['steps'][number];

/** One 13px glyph per step, so the marker column never shifts between states. */
function StepMarker({ status }: { status: PlanStep['status'] }) {
  switch (status) {
    case 'completed':
      return <Check size={13} weight="bold" className="text-positive" aria-hidden="true" />;
    case 'in_progress':
      return <CircleNotch size={13} className="animate-spin text-info" aria-hidden="true" />;
    default:
      return <Circle size={13} className="text-muted-foreground/70" aria-hidden="true" />;
  }
}

/** A plan the agent published. Steps are text; status is decoration only. */
export function PlanBlockView({ block }: { block: PlanBlock }) {
  const total = block.steps.length;
  const completed = block.steps.filter((step) => step.status === 'completed').length;

  return (
    <TranscriptBlockCard data-block="plan" className="bg-card/65 px-3.5 py-2.5">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <div className="min-w-0 truncate text-ui-sm font-medium">{block.title ?? 'Plan'}</div>
        <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground tabular-nums">
          {`${completed}/${total}`}
        </span>
      </div>
      <ol className="space-y-1">
        {block.steps.map((step, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: plan steps are positional (core's PlanStep carries no id) and only ever append
          <li key={index} className="flex items-start gap-2 text-ui-sm">
            <span className="mt-0.5 flex shrink-0 items-center justify-center">
              <StepMarker status={step.status} />
            </span>
            <span
              className={cn(
                'min-w-0 flex-1 [overflow-wrap:anywhere]',
                step.status === 'completed' ? 'text-muted-foreground line-through' : 'text-foreground',
              )}
            >
              <span className="sr-only">
                {step.status === 'completed'
                  ? 'Completed: '
                  : step.status === 'in_progress'
                    ? 'In progress: '
                    : 'Pending: '}
              </span>
              {step.title}
            </span>
          </li>
        ))}
      </ol>
    </TranscriptBlockCard>
  );
}
