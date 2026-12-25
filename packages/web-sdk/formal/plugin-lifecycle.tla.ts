/**
 * DIRECT — exercises `packages/web-sdk/src/plugins/lifecycle-types.ts`
 * (`canTransition`, `isRunning`).
 *
 * State: `status` explores the plugin lifecycle FSM table.
 * Bounds: all 11 plugin lifecycle states.
 * No constraints or symmetry reductions.
 * Exclusions: manager boot/hook execution, persistence, capability grants,
 * `satisfiesApiVersion` (covered in lifecycle-guards.tla.ts).
 */
import { canTransition, isRunning } from '../src/plugins/lifecycle-types.ts';
import type { PluginLifecycleState } from '../src/plugins/manifest.ts';

let status: PluginLifecycleState = 'discovered';

export const step = (next: PluginLifecycleState) => {
  if (!canTransition(status, next)) return;
  status = next;
};

export const unloadedOnlySelfTransitions = () => {
  if (status !== 'unloaded') return true;
  return (
    canTransition('unloaded', 'unloaded') &&
    !canTransition('unloaded', 'discovered') &&
    !canTransition('unloaded', 'validated') &&
    !canTransition('unloaded', 'resolved') &&
    !canTransition('unloaded', 'initialized') &&
    !canTransition('unloaded', 'starting') &&
    !canTransition('unloaded', 'active') &&
    !canTransition('unloaded', 'degraded') &&
    !canTransition('unloaded', 'stopping') &&
    !canTransition('unloaded', 'disabled') &&
    !canTransition('unloaded', 'error')
  );
};

export const errorCanOnlyRecoverOrDisable = () =>
  status !== 'error' ||
  (canTransition('error', 'disabled') &&
    canTransition('error', 'resolved') &&
    !canTransition('error', 'active') &&
    !canTransition('error', 'starting') &&
    !canTransition('error', 'unloaded'));

export const startedStateReachesActive = () => status !== 'starting' || canTransition('starting', 'active');

export const runningPredicateMatchesStatus = () => {
  const running = status === 'active' || status === 'degraded' || status === 'initialized';
  return isRunning(status) === running && isRunning({ status }) === running;
};
