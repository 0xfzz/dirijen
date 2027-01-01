import { DirijenError } from '@dirijen/protocol/adapter';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';

/** Default total ACP setup budget, including all handshake stages. */
export const DEFAULT_SETUP_REPLY_MS = 30_000;

/** Bound setup work by its deadline or child-process exit, whichever occurs first. */
export function answeredWithin<T>(
  label: string,
  ms: number,
  exited: Promise<number>,
  work: Promise<T>,
): Promise<T> {
  const workEffect = Effect.tryPromise({
    try: () => work,
    catch: (error) => error,
  });
  const exitEffect = Effect.promise(() => exited).pipe(
    Effect.andThen(
      Effect.fail(new DirijenError('INVALID_STATE', `${label} failed: the harness process exited`)),
    ),
  );
  const timeoutEffect = Effect.sleep(Duration.millis(Math.max(0, ms))).pipe(
    Effect.andThen(Effect.fail(new DirijenError('INVALID_STATE', `${label} did not answer in time`))),
  );
  return Effect.runPromise(Effect.raceFirst(Effect.raceFirst(workEffect, exitEffect), timeoutEffect));
}
