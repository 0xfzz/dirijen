import { Badge } from '@/components/ui/badge.tsx';
import { cn } from '@/lib/utils.ts';
import type { Session } from '../../shared/api.ts';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const DOT_CLASS: Record<StatusTone, string> = {
  neutral: 'bg-subtle-foreground/60',
  info: 'bg-info',
  success: 'bg-positive',
  warning: 'bg-status-warning',
  danger: 'bg-danger-bright',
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

/** Small semantic status dot, optionally pulsing when active. */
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
    <span
      aria-hidden="true"
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        DOT_CLASS[tone],
        pulse ? 'animate-pulse' : '',
        className,
      )}
    />
  );
}

/** Quiet, unified status pill with a leading semantic dot. */
export function StatusBadge({
  tone = 'neutral',
  pulse = false,
  size = 'sm',
  children,
  className,
  title,
}: {
  tone?: StatusTone;
  pulse?: boolean;
  size?: 'default' | 'sm';
  children: string;
  className?: string;
  title?: string;
}) {
  return (
    <Badge variant={BADGE_VARIANT[tone]} size={size} title={title} className={cn('gap-1.5', className)}>
      <StatusDot tone={tone} pulse={pulse} className="size-1.5" />
      {children}
    </Badge>
  );
}
