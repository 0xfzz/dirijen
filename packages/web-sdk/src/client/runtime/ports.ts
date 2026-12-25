/**
 * Small injectable time and identity ports used by pure client folds/hooks so
 * tests can drive deterministic timestamps and ids instead of wall-clock time
 * or global randomness.
 */

export interface Clock {
  now(): number;
}

export interface IdGenerator {
  next(): string;
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

export function createCounterIdGenerator(prefix = 'id'): IdGenerator {
  let counter = 0;
  return {
    next: () => {
      counter += 1;
      return `${prefix}_${counter}`;
    },
  };
}
