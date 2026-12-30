import { isTerminalParticipantState } from '../participant-fsm.ts';
import { CoordError, type Participant, type ParticipantId } from '../types.ts';
import type { RecipePorts } from './types.ts';

const swallow = async (operation: () => Promise<unknown>): Promise<void> => {
  try {
    await operation();
  } catch {
    // Cleanup is best-effort; one failed step must never skip later cleanup.
  }
};

/**
 * Cancel still-active recipe participants and close a recipe-owned run failed.
 * A spend-budget stop is not a failure: the run and its workers are left alone,
 * so running turns finish and an operator can raise the budget.
 */
export async function cleanupRecipeFailure(
  ports: RecipePorts,
  runId: ParticipantId | undefined,
  participants: readonly Participant[],
  reason: string,
  error?: unknown,
): Promise<void> {
  if (error instanceof CoordError && error.code === 'BUDGET_EXCEEDED') return;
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
