/**
 * Wire shape of a delegation: one task a chat handed to another chat that already
 * exists. Spawned children and runs are described in `coordination.ts`.
 */

export const DELEGATION_STATES = [
  'planned',
  'submitted',
  'working',
  'input_required',
  'completed',
  'failed',
  'canceled',
  'rejected',
] as const;

export type DelegationState = (typeof DELEGATION_STATES)[number];

export interface DelegationDto {
  readonly id: string;
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly clientRequestId: string;
  /** Empty while `planned`: the source chat's agent has not written it yet. */
  readonly brief: string;
  readonly includeContext: boolean;
  readonly state: DelegationState;
  /** The target turn doing the work, once the task was sent. */
  readonly turnId: string | null;
  readonly turnSeq: number | null;
  /** The start of the turn's final reply. */
  readonly resultSummary: string | null;
  readonly resultTruncated: boolean;
  readonly error: string | null;
  /** When the source chat's next prompt carried the outcome. */
  readonly consumedAt: number | null;
  /** When the chat was named; reset to the hand-over once a planned task has its brief. */
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateDelegationRequest {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly brief: string;
  /** Repeating it returns the same task instead of sending twice. */
  readonly clientRequestId: string;
  readonly includeContext?: boolean;
}

/** Not finished: waiting for the agent or the send, being worked on, or waiting for an answer. */
export function isDelegationOpen(delegation: Pick<DelegationDto, 'state'>): boolean {
  return (
    delegation.state === 'planned' ||
    delegation.state === 'submitted' ||
    delegation.state === 'working' ||
    delegation.state === 'input_required'
  );
}

/** Still worth a badge: open, or finished with a result the source chat has not used. */
export function isDelegationPending(delegation: Pick<DelegationDto, 'state' | 'consumedAt'>): boolean {
  return isDelegationOpen(delegation) || (delegation.state !== 'canceled' && delegation.consumedAt === null);
}
