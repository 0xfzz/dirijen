import type { Session } from '@dirijen/web-sdk';
import { StatusBadge } from '@dirijen/web-sdk/ui';
import { CheckCircle, CircleNotch, WarningCircle, WarningOctagon } from '@phosphor-icons/react';
import { sessionStateLabel } from './session-title.ts';

export function SessionLiveState({
  state,
  attentionCount,
}: {
  readonly state: Session['state'];
  readonly attentionCount: number;
}) {
  if (attentionCount > 0) {
    const label = `${attentionCount} attention request${attentionCount === 1 ? '' : 's'} waiting — needs you`;
    return (
      <StatusBadge
        tone="warning"
        pulse
        className="tabular-nums"
        data-pending-attention={attentionCount}
        title={label}
        aria-label={label}
      >
        <span className="hidden touch-or-compact:inline">Needs you · </span>
        {`${attentionCount}`}
      </StatusBadge>
    );
  }
  if (state === 'working' || state === 'starting') {
    const label = sessionStateLabel(state);
    return (
      <span title={label} className="inline-flex shrink-0 items-center text-info">
        <CircleNotch size={13} className="animate-spin" aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  if (state === 'blocked') {
    const label = sessionStateLabel(state);
    return (
      <span title={label} className="inline-flex shrink-0 items-center text-warning">
        <WarningCircle size={13} aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  if (state === 'errored') {
    const label = sessionStateLabel(state);
    return (
      <span title={label} className="inline-flex shrink-0 items-center text-destructive">
        <WarningOctagon size={13} aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  if (state === 'done') {
    const label = sessionStateLabel(state);
    return (
      <span title={label} className="inline-flex shrink-0 items-center text-muted-foreground/80">
        <CheckCircle size={13} aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return null;
}
