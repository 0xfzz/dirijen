/**
 * A fixed-capacity ring buffer.
 *
 * `push` never shifts the backing array: once full, each push overwrites the
 * oldest slot and returns the evicted value, so retaining a bounded log is
 * O(1) per item instead of an O(N) splice/shift on every write.
 */
export class RingBuffer<T> {
  readonly capacity: number;
  private readonly backing: Array<T | undefined>;
  private headIndex = 0;
  private count = 0;

  constructor(capacity: number) {
    this.capacity = Math.max(1, Math.floor(capacity));
    // Grows on demand: most per-session buffers never come close to `capacity`.
    this.backing = [];
  }

  get size(): number {
    return this.count;
  }

  get length(): number {
    return this.count;
  }

  /** Append `value`, returning the evicted oldest value when the buffer was full. */
  push(value: T): T | undefined {
    if (this.count < this.capacity) {
      this.backing[(this.headIndex + this.count) % this.capacity] = value;
      this.count += 1;
      return undefined;
    }
    const evicted = this.backing[this.headIndex];
    this.backing[this.headIndex] = value;
    this.headIndex = (this.headIndex + 1) % this.capacity;
    return evicted;
  }

  /** Remove and return the oldest value, or `undefined` when empty. */
  shift(): T | undefined {
    if (this.count === 0) return undefined;
    const value = this.backing[this.headIndex];
    this.backing[this.headIndex] = undefined;
    this.headIndex = (this.headIndex + 1) % this.capacity;
    this.count -= 1;
    if (this.count === 0) this.headIndex = 0;
    return value;
  }

  /** The value at `index` (negative counts from the end), or `undefined` when out of range. */
  at(index: number): T | undefined {
    const resolved = index < 0 ? this.count + index : index;
    if (resolved < 0 || resolved >= this.count) return undefined;
    return this.backing[(this.headIndex + resolved) % this.capacity];
  }

  /** A snapshot of the retained values, oldest first. */
  toArray(): T[] {
    const out = new Array<T>(this.count);
    for (let i = 0; i < this.count; i += 1) {
      // Slots within `count` are always filled (a stored `undefined` included).
      out[i] = this.backing[(this.headIndex + i) % this.capacity] as T;
    }
    return out;
  }

  clear(): void {
    this.backing.fill(undefined);
    this.headIndex = 0;
    this.count = 0;
  }

  *[Symbol.iterator](): Iterator<T> {
    for (let i = 0; i < this.count; i += 1) {
      yield this.at(i) as T;
    }
  }
}
