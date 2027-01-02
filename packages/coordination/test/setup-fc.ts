/**
 * Shared fast-check v5 run profile for `@dirijen/coordination`.
 */
import * as fc from 'fast-check';

export const fcParams = {
  numRuns: process.env['FC_PROFILE'] === 'deep' ? 1_000 : 100,
  ...(process.env['FC_SEED'] ? { seed: Number(process.env['FC_SEED']) } : {}),
  plugins: [fc.interruptAfterTimeLimit(10_000, { failOnInterrupt: true })],
} satisfies Omit<fc.Parameters, 'examples'>;
