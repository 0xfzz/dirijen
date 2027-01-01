/**
 * Hands finished delegations to the source chat's next prompt. They are marked
 * used when taken, and given back if the runtime does not accept that prompt.
 */
import { type CoordService, formatDelegationResults } from '@dirijen/coordination';
import type { Dirijen } from '@dirijen/protocol';
import type { ClientState } from '../client-state.ts';
import { chatTitles } from './delegation-titles.ts';

export interface PendingDelegationResults {
  /** Prompt context to prepend; `undefined` when there is nothing to report. */
  readonly block: string | undefined;
  /** The prompt was refused: report these again next time. */
  release(): void;
}

const NONE: PendingDelegationResults = { block: undefined, release: () => undefined };

export async function takeDelegationResults(input: {
  readonly coordination: CoordService | undefined;
  readonly dirijen: Dirijen;
  readonly clientState: Pick<ClientState, 'decorateSession'>;
  readonly sessionId: string;
  readonly text: string;
}): Promise<PendingDelegationResults> {
  const { coordination, dirijen, clientState, sessionId } = input;
  // A slash command reads its own input; context added to it would corrupt it.
  if (coordination === undefined || input.text.trimStart().startsWith('/')) return NONE;
  const results = coordination.delegations.takeResults(sessionId);
  if (results.length === 0) return NONE;
  const titles = await chatTitles(
    dirijen,
    clientState,
    results.map((result) => result.targetSessionId),
  );
  return {
    block: formatDelegationResults(results, (target) => titles.get(target) ?? target),
    release: () => coordination.delegations.releaseResults(results.map((result) => result.id)),
  };
}
