/**
 * Shared clock/countdown hooks for the client UI.
 *
 * Everything that ticks reads time through an injectable clock and timer
 * scheduler, and callers may pass a fixed `now` value (a host-supplied clock
 * snapshot) to render a deterministic state without starting a timer. Each
 * mounted consumer owns at most one interval, cleaned up on deactivation or
 * unmount; countdowns additionally stop ticking once they reach their deadline.
 */
import type { AttentionRequest } from '@dirijen/web-sdk';
import { useEffect, useState } from 'react';

export interface NowScheduler {
  readonly setInterval: (callback: () => void, intervalMs: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
}

const systemScheduler: NowScheduler = {
  setInterval: (callback, intervalMs) => globalThis.setInterval(callback, intervalMs),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

export interface NowOptions {
  readonly intervalMs?: number | undefined;
  /** Host-supplied fixed clock value; renders without starting a timer. */
  readonly now?: number | undefined;
  /** Injected wall clock; defaults to `Date.now`. */
  readonly clock?: (() => number) | undefined;
  /** Injected timer scheduler; defaults to the host `setInterval`/`clearInterval`. */
  readonly scheduler?: NowScheduler | undefined;
}

export interface CountdownState {
  readonly now: number;
  readonly remainingMs: number | null;
  readonly expired: boolean;
  readonly seconds: number | null;
}

const DEFAULT_INTERVAL_MS = 1000;

function resolveNowOptions(options: number | NowOptions): NowOptions {
  return typeof options === 'number' ? { intervalMs: options } : options;
}

function useTickingNow(active: boolean, options: NowOptions, stopAt?: number): number {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const fixedNow = options.now;
  const clock = options.clock ?? Date.now;
  const scheduler = options.scheduler ?? systemScheduler;
  const [now, setNow] = useState(() => fixedNow ?? clock());

  useEffect(() => {
    if (fixedNow !== undefined || !active) return;
    const read = clock;
    const initial = read();
    setNow(initial);
    if (stopAt !== undefined && initial >= stopAt) return;

    let handle: unknown;
    let cleared = false;
    const stop = (): void => {
      if (cleared || handle === undefined) return;
      cleared = true;
      scheduler.clearInterval(handle);
    };
    const tick = (): void => {
      const next = read();
      setNow(next);
      if (stopAt !== undefined && next >= stopAt) stop();
    };
    handle = scheduler.setInterval(tick, intervalMs);
    return stop;
  }, [active, clock, fixedNow, intervalMs, scheduler, stopAt]);

  return fixedNow ?? now;
}

/** A ticking `now`; only polls while `active`, so ordinary cards stay still. */
export function useNow(active: boolean, options: number | NowOptions = {}): number {
  return useTickingNow(active, resolveNowOptions(options));
}

/** Pure countdown derivation from a deadline and a clock reading. */
export function countdownFrom(expiresAt: number | undefined, now: number): CountdownState {
  const remainingMs = expiresAt === undefined ? null : expiresAt - now;
  const expired = remainingMs !== null && remainingMs <= 0;
  const seconds = remainingMs === null || expired ? null : Math.ceil(remainingMs / 1000);
  return { now, remainingMs, expired, seconds };
}

/** Live expiry state for a request: ticks only while it carries a future deadline. */
export function useExpiryCountdown(
  request: Pick<AttentionRequest, 'expiresAt'>,
  options: NowOptions = {},
): CountdownState {
  const now = useTickingNow(request.expiresAt !== undefined, options, request.expiresAt);
  return countdownFrom(request.expiresAt, now);
}
