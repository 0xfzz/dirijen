import { isTerminalParticipantState } from '../participant-fsm.ts';
import type { Participant, ParticipantId } from '../types.ts';
import type { RecipePorts } from './types.ts';

const swallow = async (operation: () => Promise<unknown>): Promise<void> => {
  try {
    await operation();
  } catch {
    // Cleanup is best-effort; one failed step must never skip later cleanup.
  }
};

/** Cancel still-active recipe participants and close a recipe-owned run failed. */
export async function cleanupRecipeFailure(
  ports: RecipePorts,
  runId: ParticipantId | undefined,
  participants: readonly Participant[],
  reason: string,
): Promise<void> {
  for (const participant of participants) {
    let latest: Participant | null = participant;
    try {
      latest = await ports.participants.get(participant.id);
    } catch {
      latest = participant;
    }
    if (latest !== null && !isTerminalParticipantState(latest.state)) {
      await swallow(() => ports.participants.cancel(latest.id, reason, { cascade: true }));
    }
  }
  const runs = ports.runs;
  if (runId !== undefined && runs !== undefined) {
    await swallow(() => runs.close(runId, 'failed'));
  }
}
