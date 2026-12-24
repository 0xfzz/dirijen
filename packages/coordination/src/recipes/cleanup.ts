import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { Participant, ParticipantId } from '../types.ts';
import type { RecipePorts } from './types.ts';

/** Cancel still-active recipe participants and close a recipe-owned run failed. */
export async function cleanupRecipeFailure(
  ports: RecipePorts,
  runId: ParticipantId | undefined,
  participants: readonly Participant[],
  reason: string,
): Promise<void> {
  for (const participant of participants) {
    const latest = await ports.participants.get(participant.id).catch(() => participant);
    if (latest !== null && !isTerminalParticipantState(latest.state)) {
      await ports.participants.cancel(latest.id, reason, { cascade: true }).catch(() => {});
    }
  }
  if (runId !== undefined && ports.runs !== undefined) {
    await ports.runs.close(runId, 'failed').catch(() => {});
  }
}
