/**
 * Drive one adapter turn to completion inside an Effect, folding events and
 * closing open task/subagent lifetimes on abnormal completion or interruption.
 */

import type { AdapterCtx, AgentAdapter, AgentEvent, Session, Turn } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import { Cause, Duration, Effect } from 'effect';
import type { Bus } from '../../bus.ts';
import type { EventReducer } from './reducer.ts';

export interface ConsumeTurnDeps {
  readonly ctx: AdapterCtx;
  readonly bus: Bus;
  readonly reduce: EventReducer;
}

/**
 * Drive the adapter to completion, folding every event into the turn and the
 * session. The Effect owns the async iterator: interruption returns it and
 * abnormal completion closes any lifetimes it left running.
 */
export function consumeTurnEffect(
  deps: ConsumeTurnDeps,
  session: Session,
  adapter: AgentAdapter,
  turn: Turn,
  source: () => Promise<AsyncIterable<AgentEvent>>,
  signal: AbortSignal,
): Effect.Effect<string, unknown> {
  let stopReason = 'unknown';
  const openTasks = new Set<string>();
  const openSubagents = new Set<string>();
  const publishEvent = (event: AgentEvent): void => {
    const item = deps.bus.publishAgent({
      sessionId: session.id,
      adapterId: adapter.id,
      parentSessionId: session.parentSessionId,
      turnId: turn.id,
      event,
    });
    session.lastSeq = item.seq;
    deps.reduce(session, event);
  };
  const closeOpenLifetimes = (): void => {
    if (openTasks.size === 0 && openSubagents.size === 0) return;
    for (const taskId of openTasks) publishEvent({ type: 'task.finished', taskId, status: 'cancelled' });
    for (const agentId of openSubagents)
      publishEvent({ type: 'subagent.finished', agentId, status: 'cancelled' });
    const parts: string[] = [];
    if (openTasks.size > 0) {
      parts.push(
        `${openTasks.size} background task${openTasks.size === 1 ? ' was' : 's were'} still running`,
      );
    }
    if (openSubagents.size > 0) {
      parts.push(
        `${openSubagents.size} subagent${openSubagents.size === 1 ? ' was' : 's were'} still running`,
      );
    }
    publishEvent({
      type: 'notice',
      level: 'warning',
      message: `the turn ended while ${parts.join(', ')} — marked cancelled in the transcript`,
    });
    openTasks.clear();
    openSubagents.clear();
  };
  let finalReason: string | undefined;
  const finish = (): string => {
    if (finalReason !== undefined) return finalReason;
    finalReason = signal.aborted ? 'cancelled' : stopReason;
    if (finalReason === 'cancelled' || finalReason === 'error' || finalReason === 'unknown') {
      closeOpenLifetimes();
    }
    return finalReason;
  };
  const handleError = (error: unknown): void => {
    if (signal.aborted) return;
    const message = errorMessage(error);
    session.error = message;
    deps.bus.publishAgent({
      sessionId: session.id,
      adapterId: adapter.id,
      parentSessionId: session.parentSessionId,
      turnId: turn.id,
      event: { type: 'error', message, fatal: true },
    });
    stopReason = 'error';
  };
  const releaseIterator = (iterator: AsyncIterator<AgentEvent>): Effect.Effect<void> =>
    Effect.promise(() =>
      Promise.resolve(iterator.return?.()).then(
        () => undefined,
        (error: unknown) => {
          deps.ctx.log.debug({
            msg: 'turn iterator cleanup failed',
            sessionId: session.id,
            error: errorMessage(error),
          });
        },
      ),
    ).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(250),
        orElse: () =>
          Effect.sync(() => {
            deps.ctx.log.debug({ msg: 'turn iterator cleanup timed out', sessionId: session.id });
          }),
      }),
    );

  const body = Effect.gen(function* () {
    const iterator = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: async () => (await source())[Symbol.asyncIterator](),
        catch: (error) => error,
      }),
      releaseIterator,
    );
    for (;;) {
      if (signal.aborted) {
        stopReason = 'cancelled';
        break;
      }
      const next = yield* Effect.tryPromise({
        try: () => iterator.next(),
        catch: (error) => error,
      });
      if (next.done) break;
      const event = next.value;
      const item = deps.bus.publishAgent({
        sessionId: session.id,
        adapterId: adapter.id,
        parentSessionId: session.parentSessionId,
        turnId: turn.id,
        event,
      });
      session.lastSeq = item.seq;
      deps.reduce(session, event);

      if (event.type === 'task.started') openTasks.add(event.taskId);
      else if (event.type === 'task.finished') openTasks.delete(event.taskId);
      else if (event.type === 'subagent.started') openSubagents.add(event.agentId);
      else if (event.type === 'subagent.finished') openSubagents.delete(event.agentId);

      if (event.type === 'session.started' && event.model) turn.model = event.model;
      if (event.type === 'text.delta' && !event.agentId) turn.text += event.text;
      if (event.type === 'turn.completed') {
        stopReason = event.stopReason;
        turn.stopReason = event.stopReason;
        if (event.structured !== undefined) turn.structured = event.structured;
      }
      if (event.type === 'error' && event.fatal) stopReason = 'error';
    }
  }).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
      handleError(Cause.squash(cause));
      stopReason = signal.aborted ? 'cancelled' : 'error';
      return Effect.void;
    }),
  );
  return Effect.scoped(body).pipe(
    Effect.map(() => finish()),
    Effect.ensuring(
      Effect.sync(() => {
        // Interruption skips `map`; finalize still closes open lifetimes.
        finish();
      }),
    ),
  );
}
