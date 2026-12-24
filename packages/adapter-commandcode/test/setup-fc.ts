/**
 * Shared fast-check v4 run profile.
 *
 * Default: 300 runs, interrupt after 10s marked as failure. `FC_PROFILE=deep`
 * raises to 5,000 runs for soak checks; `FC_SEED=<n>` pins a replayable seed
 * (unset = fast-check's own random seed, so runs are not frozen to one path).
 */
import type { Parameters } from 'fast-check';

export const fcParams = {
  numRuns: process.env['FC_PROFILE'] === 'deep' ? 5_000 : 300,
  ...(process.env['FC_SEED'] ? { seed: Number(process.env['FC_SEED']) } : {}),
  interruptAfterTimeLimit: 10_000,
  markInterruptAsFailure: true,
} satisfies Omit<Parameters, 'examples'>;
