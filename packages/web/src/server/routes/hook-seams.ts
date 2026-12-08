/**
 * Shared `ServerHookPipeline` seams for route mutations.
 *
 * `before*` hooks may rewrite the payload or veto with `{ cancel, reason }`;
 * `after*` hooks may rewrite the result. Centralised so every route applies
 * the same cancel/merge semantics instead of re-implementing them inline.
 */

import type { HookName } from '@dirijen/web-sdk/server';
import { HttpError } from '../http.ts';
import type { WireServices } from '../router.ts';

type Hooks = WireServices['hooks'];

export interface HookDenial {
  readonly status: number;
  readonly code: string;
  readonly reason: string;
}

const merge = <P extends object>(payload: P, hooked: unknown): P =>
  typeof hooked === 'object' && hooked !== null ? { ...payload, ...(hooked as Partial<P>) } : payload;

/** Run a `before*` hook; throws `denial` when a plugin cancels. No-op without a pipeline. */
export async function runBeforeHook<P extends object>(
  hooks: Hooks,
  name: HookName,
  payload: P,
  denial: HookDenial,
): Promise<P> {
  if (hooks === undefined) return payload;
  const hooked = await hooks.run(name, payload);
  const verdict = hooked as { cancel?: boolean; reason?: string } | undefined;
  if (verdict?.cancel === true) {
    throw new HttpError(denial.status, denial.code, verdict.reason ?? denial.reason);
  }
  return merge(payload, hooked);
}

/** Run an `after*` hook; returns the (possibly rewritten) payload. No-op without a pipeline. */
export async function runAfterHook<P extends object>(hooks: Hooks, name: HookName, payload: P): Promise<P> {
  if (hooks === undefined) return payload;
  return merge(payload, await hooks.run(name, payload));
}
