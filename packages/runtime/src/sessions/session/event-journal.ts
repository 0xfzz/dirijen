/**
 * One publish + reduce + `lastSeq` helper for agent events, so every event
 * path updates session bookkeeping identically.
 */
import type { AgentEvent, Session, StreamItem } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';
import type { EventReducer } from './reducer.ts';

export interface SessionEventJournalDeps {
  readonly bus: Pick<Bus, 'publishAgent'>;
  readonly reduce?: EventReducer;
}

export interface PublishSessionAgentInput {
  /** Session record to stamp `lastSeq` and fold into (when loaded). */
  readonly session?: Session | undefined;
  /** Explicit identifiers for events raised without a loaded session. */
  readonly sessionId?: string | undefined;
  readonly adapterId: string;
  readonly parentSessionId?: string | null | undefined;
  readonly turnId?: string | undefined;
  readonly event: AgentEvent;
}

export interface SessionEventJournal {
  publishAgent(input: PublishSessionAgentInput): StreamItem;
}

export function createSessionEventJournal(deps: SessionEventJournalDeps): SessionEventJournal {
  return {
    publishAgent(input) {
      const sessionId = input.session?.id ?? input.sessionId;
      if (sessionId === undefined) {
        throw new Error('publishAgent requires a session or sessionId');
      }
      const item = deps.bus.publishAgent({
        sessionId,
        adapterId: input.adapterId,
        parentSessionId: input.session?.parentSessionId ?? input.parentSessionId ?? null,
        ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
        event: input.event,
      });
      if (input.session !== undefined) {
        input.session.lastSeq = item.seq;
        deps.reduce?.(input.session, input.event);
      }
      return item;
    },
  };
}
