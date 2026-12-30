/**
 * Pure ordering for the "Needs you" inbox: which asks are still waiting, which
 * has waited longest, and which blocked agent comes after the one on screen.
 */

export interface WaitingAsk {
  readonly id: string;
  readonly sessionId: string;
  readonly createdAt: number;
  readonly expiresAt?: number | undefined;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Longest-waiting first; ids break ties so the order never depends on arrival. */
export function compareByWait(a: WaitingAsk, b: WaitingAsk): number {
  return a.createdAt - b.createdAt || compareText(a.sessionId, b.sessionId) || compareText(a.id, b.id);
}

/** The asks someone can still answer, longest-waiting first. */
export function selectWaiting<T extends WaitingAsk>(asks: readonly T[], now: number): T[] {
  return asks.filter((ask) => ask.expiresAt === undefined || ask.expiresAt > now).sort(compareByWait);
}

/**
 * The oldest ask of the blocked agent after `currentSessionId`, in wait order
 * and wrapping around. An agent that is not blocked (or none) starts at the
 * longest-waiting one.
 */
export function nextBlocked<T extends WaitingAsk>(
  waiting: readonly T[],
  currentSessionId: string | null,
): T | undefined {
  const perAgent = new Map<string, T>();
  for (const ask of [...waiting].sort(compareByWait)) {
    if (!perAgent.has(ask.sessionId)) perAgent.set(ask.sessionId, ask);
  }
  const agents = [...perAgent.values()];
  if (agents.length === 0) return undefined;
  const current = agents.findIndex((ask) => ask.sessionId === currentSessionId);
  return agents[(current + 1) % agents.length];
}
