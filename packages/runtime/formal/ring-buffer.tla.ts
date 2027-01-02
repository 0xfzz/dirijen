/**
 * DIRECT — exercises `packages/runtime/src/ring-buffer.ts` (`RingBuffer` push,
 * shift, at, toArray, clear, size, and bounded eviction).
 *
 * State: `snapshot` (≤2 retained values), `size`, `ops` 0..4, last action
 * records (`lastAction`, `lastValue`, `lastEvicted`, `lastShifted`).
 * Bounds: capacity 2, values `1|2|3`, at most 4 mutating operations.
 * Properties: capacity bound; snapshot matches size/toArray; push appends or
 * evicts the oldest; shift removes the oldest and returns it; clear empties;
 * at(0)/at(-1) agree with snapshot.
 * Exclusions: zero/NaN capacities beyond constructor clamping, iterator
 * internals.
 */
import { TLA } from 'tla-ts';
import { RingBuffer } from '../src/ring-buffer.ts';

type Value = 1 | 2 | 3;
type Action = 'none' | 'push' | 'shift' | 'clear';
type LastValue = Value | 0 | 'none';

const CAPACITY = 2;

let snapshot: Value[] = [];
let size = 0;
let ops: 0 | 1 | 2 | 3 | 4 = 0;
let lastAction: Action = 'none';
let lastValue: LastValue = 'none';
let lastEvicted: LastValue = 'none';
let lastShifted: LastValue = 'none';

const build = (): RingBuffer<Value> => {
  const buffer = new RingBuffer<Value>(CAPACITY);
  for (const value of snapshot) buffer.push(value);
  return buffer;
};

const sameValues = (a: Value[], b: Value[]): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

export const pushValue = (value: Value) => {
  if (ops >= 4 || snapshot.length >= 3) return;
  const buffer = build();
  const evicted = buffer.push(value);
  snapshot = buffer.toArray();
  size = buffer.size;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastAction = 'push';
  lastValue = value;
  lastEvicted = evicted === undefined ? 0 : evicted;
};

export const shiftValue = () => {
  if (ops >= 4 || snapshot.length >= 3) return;
  const buffer = build();
  const shifted = buffer.shift();
  snapshot = buffer.toArray();
  size = buffer.size;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastAction = 'shift';
  lastValue = 'none';
  lastShifted = shifted === undefined ? 0 : shifted;
};

export const clearBuffer = () => {
  if (ops >= 4 || snapshot.length >= 3) return;
  const buffer = build();
  buffer.clear();
  snapshot = buffer.toArray();
  size = buffer.size;
  ops = (ops + 1) as 0 | 1 | 2 | 3 | 4;
  lastAction = 'clear';
  lastValue = 'none';
};

export const capacityBounded = () => size <= CAPACITY && snapshot.length === size;
export const sizeMatchesSnapshot = () => build().size === size && sameValues(build().toArray(), snapshot);
export const endsAgreeWithSnapshot = () => {
  const buffer = build();
  if (snapshot.length === 0) {
    return buffer.at(0) === undefined && buffer.at(-1) === undefined;
  }
  return buffer.at(0) === snapshot[0] && buffer.at(-1) === snapshot[snapshot.length - 1];
};

export const pushMatchesRingRules = TLA.always(
  (before: { snapshot: Value[]; size: number; ops: 0 | 1 | 2 | 3 | 4 }) => {
    if (lastAction !== 'push' || lastValue === 'none' || lastValue === 0) return true;
    const expected =
      before.snapshot.length >= CAPACITY
        ? [before.snapshot[1] as Value, lastValue]
        : [...before.snapshot, lastValue];
    const expectedEvicted = before.snapshot.length >= CAPACITY ? before.snapshot[0] : 0;
    return (
      sameValues(snapshot, expected) &&
      size === expected.length &&
      lastEvicted === expectedEvicted &&
      ops === before.ops + 1
    );
  },
);

export const shiftRemovesOldest = TLA.always((before: { snapshot: Value[]; ops: 0 | 1 | 2 | 3 | 4 }) => {
  if (lastAction !== 'shift') return true;
  const first = before.snapshot[0];
  const expected = before.snapshot.slice(1);
  const expectedShifted = first === undefined ? 0 : first;
  return (
    sameValues(snapshot, expected) &&
    size === expected.length &&
    lastShifted === expectedShifted &&
    ops === before.ops + 1
  );
});

export const clearEmptiesBuffer = TLA.always(
  (before: { ops: 0 | 1 | 2 | 3 | 4 }) =>
    lastAction !== 'clear' || (snapshot.length === 0 && size === 0 && ops === before.ops + 1),
);
