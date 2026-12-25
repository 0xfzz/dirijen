/**
 * SSE frame encoding and per-connection delta micro-coalescer for `/api/events`.
 */

import { isCoalescableDelta, mergeDeltaFrames, type PendingSseFrame } from '../routes/sse-frames.ts';

const sseEncoder = new TextEncoder();

export function encodeSseFrame(payload: unknown, id?: string): Uint8Array {
  const data = JSON.stringify(payload);
  return sseEncoder.encode(id !== undefined ? `id: ${id}\ndata: ${data}\n\n` : `data: ${data}\n\n`);
}

export type { PendingSseFrame } from '../routes/sse-frames.ts';

export interface SseDeltaCoalescerOptions {
  /** Micro-window in ms. Default 8. */
  readonly windowMs?: number;
  /** Whether burst deltas may be buffered right now (checked per delta). */
  readonly shouldCoalesce: () => boolean;
  /** Publish one flushed batch (single frame, or one session's window). */
  readonly sink: (frames: readonly PendingSseFrame[]) => void;
  /** Timer injection for tests. Default: unref'd `setTimeout`. */
  readonly schedule?: (run: () => void, delayMs: number) => unknown;
  readonly unschedule?: (handle: unknown) => void;
}

export const SSE_DELTA_COALESCE_WINDOW_MS = 8;

export { isCoalescableDelta } from '../routes/sse-frames.ts';

export function mergeCoalescedDeltaFrames(frames: readonly PendingSseFrame[]): PendingSseFrame[] {
  return mergeDeltaFrames(frames, encodeSseFrame);
}

/**
 * Per-connection micro-coalescer for burst `text.delta`/`thinking.delta`
 * frames. When `shouldCoalesce()` allows it, deltas are buffered per session
 * for one short window and handed to the sink as a batch (the sink preserves
 * the exact wire bytes). Any non-delta frame flushes that session's pending
 * batch first, then publishes immediately, so terminal/state/attention
 * frames never wait behind deltas and per-session order is preserved.
 * `clear()` drops pending frames on disconnect (a reconnect replays from
 * the last received seq) and cancels the timer.
 */
export class SseDeltaCoalescer {
  readonly #windowMs: number;
  readonly #shouldCoalesce: () => boolean;
  readonly #sink: (frames: readonly PendingSseFrame[]) => void;
  readonly #schedule: (run: () => void, delayMs: number) => unknown;
  readonly #unschedule: (handle: unknown) => void;
  readonly #pending = new Map<string, PendingSseFrame[]>();
  #timer: unknown = null;
  #timerArmed = false;

  constructor(options: SseDeltaCoalescerOptions) {
    this.#windowMs = options.windowMs ?? SSE_DELTA_COALESCE_WINDOW_MS;
    this.#shouldCoalesce = options.shouldCoalesce;
    this.#sink = options.sink;
    this.#schedule =
      options.schedule ??
      ((run, delayMs) => {
        const timer = setTimeout(run, delayMs);
        if (
          typeof timer === 'object' &&
          timer !== null &&
          'unref' in timer &&
          typeof timer.unref === 'function'
        ) {
          timer.unref();
        }
        return timer;
      });
    this.#unschedule =
      options.unschedule ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  push(frame: PendingSseFrame): void {
    const sessionId = frame.item.sessionId ?? '';
    if (isCoalescableDelta(frame.item) && this.#shouldCoalesce()) {
      const bucket = this.#pending.get(sessionId) ?? [];
      bucket.push(frame);
      this.#pending.set(sessionId, bucket);
      this.#armTimer();
      return;
    }
    // Any immediate frame must not overtake an older pending batch for its session.
    this.flushSession(sessionId);
    this.#sink([frame]);
  }

  flushSession(sessionId: string): void {
    const bucket = this.#pending.get(sessionId);
    if (bucket === undefined) return;
    this.#pending.delete(sessionId);
    if (this.#pending.size === 0) this.#disarmTimer();
    this.#sink(bucket);
  }

  flushAll(): void {
    for (const key of [...this.#pending.keys()]) {
      this.flushSession(key);
    }
  }

  clear(): void {
    this.#pending.clear();
    this.#disarmTimer();
  }

  get pendingCount(): number {
    let count = 0;
    for (const bucket of this.#pending.values()) count += bucket.length;
    return count;
  }

  #armTimer(): void {
    if (this.#timerArmed) return;
    this.#timerArmed = true;
    this.#timer = this.#schedule(() => {
      this.#timerArmed = false;
      this.#timer = null;
      this.flushAll();
    }, this.#windowMs);
  }

  #disarmTimer(): void {
    if (!this.#timerArmed) return;
    this.#timerArmed = false;
    this.#unschedule(this.#timer);
    this.#timer = null;
  }
}
