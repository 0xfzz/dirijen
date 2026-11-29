import { WireError } from '../lib/api.ts';

/**
 * One place that turns any thrown value into text a human can act on.
 *
 * Core owns the remediation (`hint`); the client only carries it through, so a
 * refusal reads as "what happened — what to do about it", never a bare status.
 */
export function describeError(error: unknown): string {
  if (error instanceof WireError) {
    return error.hint === undefined || error.hint === ''
      ? error.message
      : `${error.message} — ${error.hint}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
