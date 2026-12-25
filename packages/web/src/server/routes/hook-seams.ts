/**
 * Shared `ServerHookPipeline` seams for route mutations.
 *
 * Thin route-facing wrappers over the SDK's typed hook helpers:
 * - `runBeforeHook` runs a typed `before*` hook (rewrite + `{ cancel, reason }`
 *   veto mapped onto the caller's HTTP denial) and returns the merged payload.
 * - `runAfterHook` runs a typed `after*` hook (rewrite only) and returns the
 *   merged payload.
 * - `runNotifyHook` runs a typed observe-only hook and returns the input.
 *
 * No pipeline / no registered handlers is the exact-input identity.
 */

import {
  type BuiltinHookName,
  type HookName,
  type HookPayloadMap,
  type PluginHookName,
  runAfter,
  runBefore,
  runNotify,
} from '@dirijen/web-sdk/server';
import { HttpError } from '../http.ts';
import type { WireServices } from '../router.ts';

type Hooks = WireServices['hooks'];

export interface HookDenial {
  readonly status: number;
  readonly code: string;
  readonly reason: string;
}

/** Run a typed `before*` hook; throws `denial` when a plugin vetoes. */
export function runBeforeHook<K extends BuiltinHookName>(
  hooks: Hooks,
  name: K,
  payload: HookPayloadMap[K],
  denial: HookDenial,
): Promise<HookPayloadMap[K]>;
export function runBeforeHook<P = unknown>(
  hooks: Hooks,
  name: PluginHookName,
  payload: P,
  denial: HookDenial,
): Promise<P>;
export async function runBeforeHook<P>(
  hooks: Hooks,
  name: HookName,
  payload: P,
  denial: HookDenial,
): Promise<P> {
  if (hooks === undefined) return payload;
  return runBefore(hooks, name as PluginHookName, payload, {
    cancelError: (reason) => new HttpError(denial.status, denial.code, reason),
    defaultCancelReason: denial.reason,
  });
}

/** Run a typed `after*` hook; returns the (possibly rewritten) payload. */
export function runAfterHook<K extends BuiltinHookName>(
  hooks: Hooks,
  name: K,
  payload: HookPayloadMap[K],
): Promise<HookPayloadMap[K]>;
export function runAfterHook<P = unknown>(hooks: Hooks, name: PluginHookName, payload: P): Promise<P>;
export async function runAfterHook<P>(hooks: Hooks, name: HookName, payload: P): Promise<P> {
  if (hooks === undefined) return payload;
  return runAfter(hooks, name as PluginHookName, payload);
}

/** Run a typed observe-only hook; returned rewrites are ignored. */
export function runNotifyHook<K extends BuiltinHookName>(
  hooks: Hooks,
  name: K,
  payload: HookPayloadMap[K],
): Promise<HookPayloadMap[K]>;
export function runNotifyHook<P = unknown>(hooks: Hooks, name: PluginHookName, payload: P): Promise<P>;
export async function runNotifyHook<P>(hooks: Hooks, name: HookName, payload: P): Promise<P> {
  if (hooks === undefined) return payload;
  return runNotify(hooks, name as PluginHookName, payload);
}
