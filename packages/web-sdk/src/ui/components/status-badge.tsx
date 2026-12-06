import type { Session } from '@dirijen/web-sdk';
import { CheckCircle, CircleNotch, WarningCircle, WarningOctagon } from '@phosphor-icons/react';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONE_FG: Record<StatusTone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  success: 'text-positive',
  warning: 'text-warning',
  danger: 'text-destructive',
};

const DOT_CLASS: Record<StatusTone, string> = {
  neutral: 'bg-subtle-foreground',
  info: 'bg-info',
  success: 'bg-positive',
  warning: 'bg-warning',
  danger: 'bg-destructive',
};

const BADGE_VARIANT: Record<
  StatusTone,
  'secondary' | 'info-subtle' | 'success-subtle' | 'warning-subtle' | 'destructive-subtle'
> = {
  neutral: 'secondary',
  info: 'info-subtle',
  success: 'success-subtle',
  warning: 'warning-subtle',
  danger: 'destructive-subtle',
};

export function sessionTone(state: Session['state']): StatusTone {
  switch (state) {
    case 'working':
    case 'starting':
      return 'info';
    case 'blocked':
      return 'warning';
    case 'errored':
      return 'danger';
    case 'done':
      return 'neutral';
    default:
      return 'neutral';
  }
}

/**
 * The state glyph carries what colour alone used to: a spinner while work is in
 * flight, a check when it lands, a warning when it needs a person, an octagon
 * when it failed. Idle stays quiet — no glyph, just the word, so shape *and*
 * colour *and* text all agree and the pill never depends on colour alone.
 */
function StatusGlyph({ tone, pulse }: { tone: StatusTone; pulse: boolean }) {
  const className = cn('shrink-0', TONE_FG[tone]);
  switch (tone) {
    case 'success':
      return <CheckCircle size={13} weight="duotone" className={className} aria-hidden="true" />;
    case 'warning':
      return <WarningCircle size={13} weight="duotone" className={className} aria-hidden="true" />;
    case 'danger':
      return <WarningOctagon size={13} weight="duotone" className={className} aria-hidden="true" />;
    case 'info':
      return (
        <CircleNotch
          size={13}
          weight="duotone"
          className={cn(className, pulse && 'animate-spin')}
          aria-hidden="true"
        />
      );
    default:
      return null;
  }
}

/**
 * Presence dot for avatars and live regions — the one place a bare dot is
 * allowed, because it sits *on* a surface that carries its own label. `pulse`
 * emits a scale-out halo rather than dimming the dot itself, so liveness never
 * reads as a web loading shimmer.
 */
export function StatusDot({
  tone = 'neutral',
  pulse = false,
  className,
}: {
  tone?: StatusTone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cn('relative inline-flex size-2 shrink-0', className)}>
      {pulse ? <span className={cn('pi-halo absolute inset-0 rounded-full', DOT_CLASS[tone])} /> : null}
      <span className={cn('relative size-full rounded-full', DOT_CLASS[tone])} />
    </span>
  );
}

/** Unified status pill: a state glyph plus the word. */
export function StatusBadge({
  tone = 'neutral',
  pulse = false,
  size = 'status',
  children,
  className,
  title,
}: {
  tone?: StatusTone;
  pulse?: boolean;
  size?: 'status' | 'default' | 'sm';
  children: string;
  className?: string;
  title?: string;
}) {
  return (
    <Badge variant={BADGE_VARIANT[tone]} size={size} title={title} className={cn(className)}>
      <StatusGlyph tone={tone} pulse={pulse} />
      {children}
    </Badge>
  );
}
