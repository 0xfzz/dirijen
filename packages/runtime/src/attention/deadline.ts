/**
 * When an attention ask stops waiting. One owner for the rule, so the router,
 * the adapter binding and the card countdown can never disagree.
 */

/** The longest delay a JS timer holds; a larger one would fire immediately. */
export const MAX_ATTENTION_TIMEOUT_MS = 2_147_483_647;

/** A usable deadline in ms, or `undefined` for "none" (`0`, negative, non-finite). */
export function attentionTimeout(timeoutMs: number | undefined): number | undefined {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return undefined;
  return Math.min(Math.ceil(timeoutMs), MAX_ATTENTION_TIMEOUT_MS);
}

export type AttentionWait =
  /** Apply `onNoAnswer` now: nobody can answer and nothing bounds the wait. */
  | { readonly kind: 'immediate' }
  /** Wait for an answer; without `timeoutMs`, for as long as it takes. */
  | { readonly kind: 'wait'; readonly timeoutMs?: number };

/** Invariant: a non-interactive ask is never waited on without a deadline. */
export function planAttentionWait(interactive: boolean, timeoutMs: number | undefined): AttentionWait {
  const bounded = attentionTimeout(timeoutMs);
  if (bounded !== undefined) return { kind: 'wait', timeoutMs: bounded };
  return interactive ? { kind: 'wait' } : { kind: 'immediate' };
}

/**
 * The `expiresAt` to stamp on a raised request. A turn-ending ask is never
 * timed (the harness already finished), so it must not show a countdown.
 */
export function attentionExpiry(input: {
  readonly createdAt: number;
  readonly behaviour: 'blocking' | 'turn-ending' | undefined;
  readonly timeoutMs: number | undefined;
  /** A deadline the harness itself declared; the earlier one wins. */
  readonly declared: number | undefined;
}): number | undefined {
  const bounded = input.behaviour === 'turn-ending' ? undefined : attentionTimeout(input.timeoutMs);
  if (bounded === undefined) return input.declared;
  const expiry = input.createdAt + bounded;
  return input.declared === undefined ? expiry : Math.min(expiry, input.declared);
}
