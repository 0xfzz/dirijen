/**
 * The person named chats in this prompt: plan a hand-over to each and tell the
 * chat's agent. The note goes with every later prompt until it has handed over,
 * so a long interview does not lose it.
 */
import { type CoordService, formatHandOverNote } from '@dirijen/coordination';
import { type Dirijen, errorMessage, type Session } from '@dirijen/protocol';
import type { ClientState } from '../client-state.ts';
import { HttpError } from '../http.ts';
import { chatTitles } from './delegation-titles.ts';
import { toHttpError } from './http-errors.ts';

export interface NamedChat {
  readonly sessionId: string;
  readonly includeContext: boolean;
}

export interface HandOverContext {
  /** Prompt context to add; `undefined` when nothing is waiting. */
  readonly block: string | undefined;
  /** The prompt was refused: drop the hand-overs this prompt planned. */
  rollback(): void;
}

const NONE: HandOverContext = { block: undefined, rollback: () => undefined };

/** A harness without MCP has no tool to hand over with. */
async function assertCanHandOver(dirijen: Dirijen, session: Session): Promise<void> {
  const info = await dirijen.adapters.get(session.adapterId).catch(() => null);
  if (info?.capabilities.mcp === true) return;
  throw new HttpError(
    409,
    'INVALID_STATE',
    `${info?.name ?? session.adapterId} cannot use Dirijen tools, so it cannot hand a task to another chat`,
  );
}

async function planEach(
  coordination: CoordService,
  sourceSessionId: string,
  named: readonly NamedChat[],
): Promise<() => void> {
  const before = new Set(coordination.delegations.planned(sourceSessionId).map((task) => task.id));
  const added: string[] = [];
  const rollback = (): void => {
    for (const id of added) {
      coordination.delegations.cancel(id).catch((error: unknown) => {
        console.warn(`[web] could not drop the planned delegation ${id}: ${errorMessage(error)}`);
      });
    }
  };
  try {
    for (const chat of named) {
      const task = await coordination.delegations.plan({
        sourceSessionId,
        targetSessionId: chat.sessionId,
        includeContext: chat.includeContext,
        clientRequestId: `handover:${crypto.randomUUID()}`,
      });
      if (!before.has(task.id)) added.push(task.id);
    }
  } catch (error) {
    rollback();
    return toHttpError(error);
  }
  return rollback;
}

export async function prepareHandOver(input: {
  readonly coordination: CoordService | undefined;
  readonly dirijen: Dirijen;
  readonly clientState: Pick<ClientState, 'decorateSession'>;
  readonly session: Session;
  readonly named: readonly NamedChat[];
  /** What the person typed. */
  readonly text: string;
}): Promise<HandOverContext> {
  const { coordination, dirijen, clientState, session, named } = input;
  // A slash command reads its own input; a repeated note would corrupt it.
  if (named.length === 0 && (coordination === undefined || input.text.trimStart().startsWith('/'))) {
    return NONE;
  }
  if (coordination === undefined) {
    throw new HttpError(503, 'INVALID_STATE', 'coordination service is unavailable');
  }
  if (named.length > 0) await assertCanHandOver(dirijen, session);
  const rollback = await planEach(coordination, session.id, named);
  const waiting = coordination.delegations.planned(session.id);
  if (waiting.length === 0) return NONE;
  const titles = await chatTitles(
    dirijen,
    clientState,
    waiting.map((task) => task.targetSessionId),
  );
  return { block: formatHandOverNote(waiting, (id) => titles.get(id) ?? id), rollback };
}
