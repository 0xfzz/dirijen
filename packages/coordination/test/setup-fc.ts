/**
 * Shared fast-check v4 run profile for `@dirijen/coordination`.
 */
import type { Parameters } from 'fast-check';

export const fcParams = {
  numRuns: process.env['FC_PROFILE'] === 'deep' ? 1_000 : 100,
  ...(process.env['FC_SEED'] ? { seed: Number(process.env['FC_SEED']) } : {}),
  interruptAfterTimeLimit: 10_000,
  markInterruptAsFailure: true,
} satisfies Omit<Parameters, 'examples'>;
