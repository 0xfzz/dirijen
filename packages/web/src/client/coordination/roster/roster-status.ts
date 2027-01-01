/**
 * Status copy and tone for one roster row. Pure so the roster rows and the
 * expanded table share the same wording, and tests can pin it without a DOM.
 */

import type { CoordParticipantDto } from '@dirijen/web-sdk/client';
import type { CoordinationTone } from '../registry-core.ts';

export type RosterStatusIcon = 'spin' | 'warning' | 'check' | 'none';

export interface RosterStatus {
  readonly label: string;
  readonly tone: CoordinationTone;
  readonly icon: RosterStatusIcon;
  /** A reply is owed to the human; the row takes the emphasised name treatment. */
  readonly needsYou: boolean;
}

export interface RosterStatusInput {
  readonly needsYou: boolean;
  readonly queuePosition?: number | undefined;
  readonly unmetDependencies: number;
}

export function rosterStatus(participant: CoordParticipantDto, input: RosterStatusInput): RosterStatus {
  const { needsYou } = input;
  if (needsYou) return { label: 'Needs your answer', tone: 'warning', icon: 'warning', needsYou };
  switch (participant.state) {
    case 'blocked':
      return { label: 'Blocked', tone: 'warning', icon: 'warning', needsYou };
    case 'running':
      return { label: 'Working', tone: 'info', icon: 'spin', needsYou };
    case 'waiting':
      return { label: 'Waiting', tone: 'warning', icon: 'spin', needsYou };
    case 'queued':
      if (input.unmetDependencies > 0) {
        return { label: `Waiting on ${input.unmetDependencies}`, tone: 'neutral', icon: 'none', needsYou };
      }
      return {
        label: input.queuePosition !== undefined ? `Queued #${input.queuePosition}` : 'Queued',
        tone: 'neutral',
        icon: 'none',
        needsYou,
      };
    case 'completed':
      return { label: 'Done', tone: 'success', icon: 'check', needsYou };
    case 'failed':
      return { label: 'Failed', tone: 'danger', icon: 'warning', needsYou };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'neutral', icon: 'none', needsYou };
    default:
      return {
        label: participant.state === '' ? 'Unknown' : participant.state,
        tone: 'neutral',
        icon: 'none',
        needsYou,
      };
  }
}
