import { errorMessage } from '@dirijen/protocol';
import { WireError } from './wire-error.ts';

/**
 * One place that turns any thrown value into text a human can act on.
 *
 * Core owns the remediation (`hint`); the client only carries it through, so a
 * refusal reads as "what happened — what to do about it", never a bare status.
 * Non-wire failures fall back to the protocol formatter (and optional fallback).
 */
export function describeError(error: unknown, fallback?: string): string {
  if (error instanceof WireError) {
    return error.hint === undefined || error.hint === '' ? error.message : `${error.message} — ${error.hint}`;
  }
  return errorMessage(error, fallback);
}
