/**
 * Thin Effect -> Promise/HttpError bridge for `@dirijen/web` server boundaries.
 *
 * Expected failures (`Fail`) are mapped exhaustively by the caller to domain
 * `HttpError` instances. Unexpected defects (`Die`) and interruptions are
 * logged with full `Cause.pretty` output and surfaced as `500 INTERNAL_ERROR`
 * rather than being swallowed or misclassified as `400 INVALID_BODY`.
 */

import { HttpError } from '@dirijen/web-sdk/server';
import { Cause, Effect, Exit, Option } from 'effect';
import type { LogBuffer } from './log-buffer.ts';

export interface RunEffectOptions<E> {
  /** Exhaustive mapper from expected typed failure to HTTP error. */
  readonly mapError: (error: E) => HttpError;
  /** Optional log buffer receiving `Cause.pretty` output for defects/interrupts. */
  readonly logBuffer?: LogBuffer | undefined;
  /** Short operation label attached to defect logs. */
  readonly label?: string | undefined;
  /** Message returned for unexpected defects (defaults to generic 500 text). */
  readonly defectMessage?: string | undefined;
}

/** Execute an Effect and convert expected failures via `mapError`, defects to 500. */
export async function runEffectHttp<A, E>(
  effect: Effect.Effect<A, E>,
  options: RunEffectOptions<E>,
): Promise<A> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return exit.value;

  const expected = Cause.findErrorOption(exit.cause);
  if (Option.isSome(expected)) {
    throw options.mapError(expected.value);
  }

  const pretty = Cause.pretty(exit.cause);
  options.logBuffer?.push({
    level: 'error',
    source: 'web',
    message: options.label ? `unexpected defect in ${options.label}` : 'unexpected server defect',
    data: { cause: pretty },
  });
  throw new HttpError(500, 'INTERNAL_ERROR', options.defectMessage ?? 'internal server error');
}
