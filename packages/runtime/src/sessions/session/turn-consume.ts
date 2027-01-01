/**
 * Drive one adapter turn to completion inside an Effect, folding events and
 * closing open task/subagent lifetimes on abnormal completion or interruption.
 */

import type { AdapterCtx, AgentAdapter, AgentEvent, Session, Turn } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type { Bus } from '../../bus.ts';
import {
  DEFAULT_TRANSCRIPT_LIMITS,
  type MediaLimits,
  resolveMediaLimits,
  type TranscriptLimits,
} from '../../config/limits.ts';
import { ingestToolEvent, type MediaStoreError } from '../../media.ts';
import { createSessionEventJournal } from './event-journal.ts';
import type { EventReducer } from './reducer.ts';
import { createTurnConsumeState } from './turn-consume-state.ts';

export interface ConsumeTurnDeps {
  readonly ctx: AdapterCtx;
  readonly bus: Bus;
  readonly reduce: EventReducer;
  readonly mediaStore?: import('@dirijen/platform').MediaStorePort;
  readonly mediaLimits?: Partial<MediaLimits>;
  readonly transcriptLimits?: Partial<TranscriptLimits>;
  /** Observe folded agent events (e.g. compaction completion). */
  readonly onEvent?: (event: AgentEvent) => void;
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
  const mediaLimits = resolveMediaLimits(deps.mediaLimits);
  const iteratorCleanupMs =
    deps.transcriptLimits?.iteratorCleanupMs ?? DEFAULT_TRANSCRIPT_LIMITS.iteratorCleanupMs;
  const journal = createSessionEventJournal({ bus: deps.bus, reduce: deps.reduce });
  const publishEvent = (event: AgentEvent): void => {
    journal.publishAgent({
      session,
      adapterId: adapter.id,
      turnId: turn.id,
      event,
    });
  };
  const logMediaFailure = (error: MediaStoreError): void => {
    deps.ctx.log.warn({
      msg: 'media ingestion failed',
      sessionId: session.id,
      error: error.message,
    });
  };
  const finish = (): string => {
    const outcome = consumeState.finish({ signalAborted: signal.aborted, stopReason });
    for (const event of outcome.events) publishEvent(event);
    return outcome.reason;
  };
  const handleError = (error: unknown): void => {
    if (signal.aborted) return;
    const message = errorMessage(error);
    publishEvent({ type: 'error', message, fatal: true });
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
        duration: Duration.millis(iteratorCleanupMs),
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
      const event = yield* Effect.promise(() =>
        ingestToolEvent(next.value, deps.mediaStore, logMediaFailure, mediaLimits),
      );
      publishEvent(event);

      consumeState.observe(event);
      deps.onEvent?.(event);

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
