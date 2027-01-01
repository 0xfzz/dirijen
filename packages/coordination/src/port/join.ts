/**
 * State-based join shared by every `CoordinationPort` adapter.
 *
 * The journal head is sampled before participant state is read, so any
 * settlement that lands after the read has a seq above the sampled head and
 * wakes the wait. A late or busy waiter therefore cannot miss a settlement,
 * which a pure event wait with bounded retention could.
 */

import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { isTerminalParticipantState } from '../participant/fsm.ts';
import { CoordError, type Participant, type ParticipantId } from '../types.ts';
import type { JoinOptions } from './contract.ts';

export interface JoinSnapshot {
  readonly headSeq: number;
  readonly participants: readonly Participant[];
}

export interface JoinOps {
  /** Journal head, then participant state; in that order. */
  snapshot(ids: readonly ParticipantId[], opts: JoinOptions): Promise<JoinSnapshot>;
  /** Resolve when something may have changed after `afterSeq`, or after `timeoutMs`. */
  waitForChange(
    afterSeq: number,
    ids: readonly ParticipantId[],
    timeoutMs: number,
    opts: JoinOptions,
  ): Promise<void>;
}

/** Upper bound on a single wait, so a lost wake-up costs at most this long. */
export const JOIN_RECHECK_MS = 1_000;

const clockNow = (): number => Effect.runSync(Clock.currentTimeMillis);

export function isJoined(participants: readonly Participant[], mode: 'all' | 'any'): boolean {
  const settled = participants.filter((participant) => isTerminalParticipantState(participant.state));
  return mode === 'any' ? settled.length > 0 : settled.length === participants.length;
}

export async function joinParticipants(
  ops: JoinOps,
  ids: readonly ParticipantId[],
  opts: JoinOptions = {},
  now: () => number = clockNow,
): Promise<readonly Participant[]> {
  if (ids.length === 0) return [];
  const mode = opts.mode ?? 'all';
  const deadline = opts.timeoutMs !== undefined ? now() + Math.max(0, opts.timeoutMs) : null;
  for (;;) {
    const { headSeq, participants } = await ops.snapshot(ids, opts);
    const missing = ids.filter((id) => !participants.some((participant) => participant.id === id));
    if (missing.length > 0) {
      throw new CoordError('PARTICIPANT_NOT_FOUND', `no participant '${missing[0]}' to join`);
    }
    if (isJoined(participants, mode)) return participants;
    if (opts.signal?.aborted === true) {
      throw new CoordError('INVALID_STATE', 'join was aborted');
    }
    const remaining = deadline === null ? JOIN_RECHECK_MS : deadline - now();
    if (remaining <= 0) {
      throw new CoordError(
        'INVALID_STATE',
        `join timed out before ${mode === 'any' ? 'one' : 'all'} settled`,
      );
    }
    await ops.waitForChange(headSeq, ids, Math.min(remaining, JOIN_RECHECK_MS), opts);
  }
}
