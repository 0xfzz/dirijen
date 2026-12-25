import type { TimerPort } from './ports.ts';

/** Default timer adapter; tests inject a deterministic fake instead. */
export function createDefaultTimerPort(): TimerPort {
  return {
    setTimeout(callback, ms) {
      return setTimeout(callback, ms);
    },
    clearTimeout(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}
