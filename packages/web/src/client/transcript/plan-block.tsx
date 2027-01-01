import type { Block } from '@dirijen/web-sdk';
import { LiveAppear } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check, Circle } from '@phosphor-icons/react';
import { TranscriptBlockCard } from './transcript-block-card.tsx';

type PlanBlock = Extract<Block, { type: 'plan' }>;
type PlanStep = PlanBlock['steps'][number];

/** One 13px glyph per step, so the marker column never shifts between states. */
function StepMarker({ status }: { status: PlanStep['status'] }) {
  switch (status) {
    case 'completed':
      return <Check size={13} className="text-positive" aria-hidden="true" />;
    case 'in_progress':
      return <Circle size={13} weight="bold" className="text-info" aria-hidden="true" />;
    default:
      return <Circle size={13} className="text-muted-foreground/70" aria-hidden="true" />;
  }
}

/** A plan the agent published. Steps are text; status is decoration only. */
export function PlanBlockView({
  block,
  sessionId,
  live = false,
  appearKey,
}: {
  block: PlanBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const total = block.steps.length;
  const completed = block.steps.filter((step) => step.status === 'completed').length;
  const resolvedAppearKey =
    appearKey ?? `${sessionId ?? ''}:plan:${block.title ?? ''}:${block.steps[0]?.title ?? ''}`;

  return (
    <LiveAppear live={live} appearKey={resolvedAppearKey} className="min-w-0">
      <TranscriptBlockCard data-block="plan" className="bg-card px-4 py-3">
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h3 className="min-w-0 truncate text-ui-sm font-semibold">{block.title ?? 'Plan'}</h3>
          <span className="shrink-0 text-ui-xs text-muted-foreground tabular-nums">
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
                  'min-w-0 flex-1 wrap-anywhere',
                  step.status === 'completed' ? 'text-muted-foreground' : 'text-foreground',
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
    </LiveAppear>
  );
}
