/**
 * Drive one adapter turn to completion inside an Effect, folding events and
 * closing open task/subagent lifetimes on abnormal completion or interruption.
 */

import type { AdapterCtx, AgentAdapter, AgentEvent, Session, Turn } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import { Cause, Duration, Effect } from 'effect';
import type { Bus } from '../../bus.ts';
import type { EventReducer } from './reducer.ts';
import { createTurnConsumeState } from './turn-consume-state.ts';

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
  const consumeState = createTurnConsumeState();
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
  const finish = (): string => {
    const outcome = consumeState.finish({ signalAborted: signal.aborted, stopReason });
    for (const event of outcome.events) publishEvent(event);
    return outcome.reason;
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

      consumeState.observe(event);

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
