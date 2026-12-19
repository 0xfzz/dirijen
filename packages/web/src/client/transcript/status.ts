import type { Block } from '@dirijen/web-sdk';

/** The tool-call lifecycle as the wire states it. */
export type ToolCallStatus = Extract<Block, { type: 'tool_call' }>['status'];
/** The background-lifecycle statuses shared by `subagent` and `task`. */
export type LifecycleStatus = Extract<Block, { type: 'subagent' }>['status'];

type BadgeVariant =
  | 'default'
  | 'secondary'
  | 'success'
  | 'warning'
  | 'info'
  | 'destructive'
  | 'success-subtle'
  | 'warning-subtle'
  | 'info-subtle'
  | 'destructive-subtle'
  | 'outline';

export type StatusPresentationTone = 'neutral' | 'info' | 'pending' | 'success' | 'warning' | 'danger';

export interface StatusPresentation {
  label: string;
  variant: BadgeVariant;
  tone: StatusPresentationTone;
}

/**
 * One vocabulary for every status a block can carry, so a run reads the same
 * whether it is a tool call, a subagent or a background task. `declined` and
 * `cancelled` are deliberately distinct: one was refused, the other withdrawn.
 */
export function toolStatus(status: ToolCallStatus): StatusPresentation {
  switch (status) {
    case 'pending':
      return { label: 'pending', variant: 'outline', tone: 'pending' };
    case 'in_progress':
      return { label: 'running', variant: 'info-subtle', tone: 'info' };
    case 'ok':
      return { label: 'done', variant: 'success-subtle', tone: 'success' };
    case 'failed':
      return { label: 'failed', variant: 'destructive-subtle', tone: 'danger' };
    case 'declined':
      return { label: 'declined', variant: 'warning-subtle', tone: 'warning' };
  }
}

export function lifecycleStatus(status: LifecycleStatus): StatusPresentation {
  switch (status) {
    case 'running':
      return { label: 'running', variant: 'info-subtle', tone: 'info' };
    case 'ok':
      return { label: 'done', variant: 'success-subtle', tone: 'success' };
    case 'failed':
      return { label: 'failed', variant: 'destructive-subtle', tone: 'danger' };
    case 'cancelled':
      return { label: 'cancelled', variant: 'warning-subtle', tone: 'warning' };
  }
}

export function usageNumber(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}
