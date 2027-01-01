import { CheckCircle, Clock, SpinnerGap, WarningCircle, WarningOctagon } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';
import type { Session } from '../../contracts/index.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';
import { Spinner } from './ui/spinner.tsx';

export type StatusTone = 'neutral' | 'info' | 'pending' | 'success' | 'warning' | 'danger';
export type StatusDotTone = StatusTone | 'ws-rose';

const TONE_FG: Record<StatusTone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  pending: 'text-info',
  success: 'text-positive',
  warning: 'text-warning',
  danger: 'text-destructive',
};

const DOT_CLASS: Record<StatusDotTone, string> = {
  neutral: 'bg-muted-foreground',
  info: 'bg-info',
  pending: 'bg-info',
  success: 'bg-positive',
  warning: 'bg-warning',
  danger: 'bg-destructive',
  'ws-rose': 'bg-(--ws-3-accent)',
};

const BADGE_VARIANT: Record<
  StatusTone,
  'secondary' | 'info-subtle' | 'success-subtle' | 'warning-subtle' | 'destructive-subtle'
> = {
  neutral: 'secondary',
  info: 'info-subtle',
  pending: 'info-subtle',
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
 * flight, a clock while queued, a check when it lands, a warning when it needs a
 * person, an octagon when it failed. Idle stays quiet — no glyph, just the word.
 */
export function StatusGlyph({
  tone,
  pulse = false,
  icon,
}: {
  tone: StatusTone;
  pulse?: boolean;
  icon?: ReactNode;
}) {
  if (icon !== undefined) return <span className={cn('shrink-0', TONE_FG[tone])}>{icon}</span>;
  const className = cn('shrink-0', TONE_FG[tone]);
  switch (tone) {
    case 'success':
      return <CheckCircle size={11} className={className} aria-hidden="true" />;
    case 'warning':
      return <WarningCircle size={11} className={className} aria-hidden="true" />;
    case 'danger':
      return <WarningOctagon size={11} className={className} aria-hidden="true" />;
    case 'info':
      return pulse ? (
        <Spinner size={11} tone="info" className="shrink-0" />
      ) : (
        <SpinnerGap size={11} className={className} aria-hidden="true" />
      );
    case 'pending':
      return <Clock size={11} className={className} aria-hidden="true" />;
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
  size = 'default',
  className,
  ...props
}: {
  tone?: StatusDotTone;
  pulse?: boolean;
  size?: 'xs' | 'sm' | 'label' | 'default';
  className?: string;
} & Omit<ComponentProps<'span'>, 'children' | 'className'>) {
  // `label` is FigCraft's 7px dot that sits beside a 12px label.
  const box =
    size === 'xs' ? 'size-1.5' : size === 'sm' ? 'size-2' : size === 'label' ? 'size-1.75' : 'size-2.5';
  return (
    <span aria-hidden="true" className={cn('relative inline-flex shrink-0', box, className)} {...props}>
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
  showGlyph = true,
  icon,
  children,
  className,
  title,
  ...props
}: {
  tone?: StatusTone;
  pulse?: boolean;
  size?: 'status' | 'default' | 'sm' | 'xs';
  showGlyph?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  title?: string;
} & Omit<ComponentProps<'span'>, 'children' | 'title' | 'className'>) {
  return (
    <Badge variant={BADGE_VARIANT[tone]} size={size} title={title} className={cn(className)} {...props}>
      {showGlyph ? <StatusGlyph tone={tone} pulse={pulse} icon={icon} /> : null}
      {children}
    </Badge>
  );
}
