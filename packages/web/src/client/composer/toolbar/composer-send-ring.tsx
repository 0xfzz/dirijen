import { SvgCanvas } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ReactNode } from 'react';

/**
 * Send-state ring around the composer's round action button (FigCraft
 * "Conversation / Send Ring"). While nothing about the send itself needs
 * showing, the arc is how full the context window is. The ring is decorative:
 * the number is on the model pill, state and labels on the wrapped button.
 */
export type SendRingTone =
  | 'idle'
  | 'disabled'
  | 'sending'
  | 'uploading'
  | 'critical'
  | 'blocked'
  | 'streaming';

const RING_GEOM = {
  compact: { size: 32, center: 16, radius: 14.5, dash: '3 2.5' },
  default: { size: 38, center: 19, radius: 17.5, dash: '4 3' },
} as const;

/** Arc fraction of the circumference and its colour; `null` draws only the track. */
const ARC_BY_TONE: Record<SendRingTone, { readonly length: number; readonly className: string } | null> = {
  idle: null,
  disabled: null,
  sending: null,
  uploading: { length: 0.5, className: 'text-foreground' },
  critical: { length: 1, className: 'text-destructive' },
  blocked: { length: 1, className: 'text-warning' },
  streaming: { length: 0.5, className: 'text-foreground' },
};

/** Tones that say nothing about the send, so the arc is free for the context window. */
const CONTEXT_TONES: ReadonlySet<SendRingTone> = new Set(['idle', 'disabled', 'streaming']);

const CONTEXT_ARC_CLASS = {
  normal: 'text-foreground',
  warning: 'text-warning',
  critical: 'text-destructive',
} as const;

export interface SendRingContext {
  readonly hasPercent: boolean;
  readonly fillPercent: number;
  readonly level: keyof typeof CONTEXT_ARC_CLASS;
}

function arcFor(tone: SendRingTone, context: SendRingContext | undefined) {
  // A zero-length dash with round caps would still paint a dot.
  if (context?.hasPercent !== true || context.fillPercent <= 0 || !CONTEXT_TONES.has(tone)) {
    return ARC_BY_TONE[tone];
  }
  const length = Math.max(0, Math.min(100, context.fillPercent)) / 100;
  return { length, className: CONTEXT_ARC_CLASS[context.level] };
}

export function SendRing({
  tone,
  compact = false,
  context,
  children,
}: {
  /** Context window occupancy, drawn while the tone has nothing to say. */
  readonly context?: SendRingContext | undefined;
  readonly tone: SendRingTone;
  /** Pill rows use the design's 32px ring; the default is the 38px toolbar ring. */
  readonly compact?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const arc = arcFor(tone, context);
  const { size, center, radius, dash } = RING_GEOM[compact ? 'compact' : 'default'];
  const circumference = 2 * Math.PI * radius;

  return (
    <span
      data-ui="composer-send-ring"
      data-send-ring-tone={tone}
      data-context-fill={context?.hasPercent === true ? Math.round(context.fillPercent) : undefined}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center',
        compact ? 'size-8 touch-or-compact:size-12' : 'size-9.5 touch-or-compact:size-12',
      )}
    >
      <SvgCanvas
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
        focusable="false"
        className="pointer-events-none absolute inset-0 size-full -rotate-90"
      >
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          strokeWidth="1.5"
          className={cn('stroke-button-secondary-border', tone === 'sending' && 'stroke-ring')}
          strokeDasharray={tone === 'sending' ? dash : undefined}
        />
        {arc === null ? null : (
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            className={cn('stroke-current', arc.className)}
            strokeDasharray={`${arc.length * circumference} ${circumference}`}
          />
        )}
      </SvgCanvas>
      {children}
    </span>
  );
}
