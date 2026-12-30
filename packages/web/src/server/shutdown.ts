/**
 * What a stop signal does to a running host: the first asks it to close, a second
 * stops waiting, kills the harness trees and exits. The host is reached through a
 * port so the policy is testable without real signals or processes.
 */
import { killTrackedSpawns } from '@dirijen/platform';

export interface ShutdownPort {
  onSignal(signal: NodeJS.Signals, listener: () => void): void;
  close(): Promise<void>;
  killHarnesses(): void;
  exit(code: number): void;
  write(text: string): void;
  /** Monotonic milliseconds. */
  now(): number;
}

/**
 * A repeat this close to the first signal is the same request: a forwarding parent
 * such as `bun run` delivers one process-group signal twice.
 */
export const SIGNAL_ECHO_WINDOW_MS = 100;
/** The conventional status of a process stopped from the keyboard (128 + SIGINT). */
export const FORCED_EXIT_CODE = 130;

export function installShutdownHandlers(signals: readonly NodeJS.Signals[], port: ShutdownPort): void {
  let closingSince: number | undefined;

  const handle = (signal: NodeJS.Signals): void => {
    if (closingSince === undefined) {
      closingSince = port.now();
      port.write(`\n  ${signal} — closing sessions and shutting down… (Ctrl+C again to force)\n`);
      void port.close().then(() => port.exit(0));
      return;
    }
    // A closing terminal can repeat SIGHUP by itself; only a deliberate stop forces.
    if (signal === 'SIGHUP' || port.now() - closingSince < SIGNAL_ECHO_WINDOW_MS) return;
    // Kill before writing: the output may be gone, and the trees must not outlive us.
    port.killHarnesses();
    port.write(`\n  ${signal} — forcing shutdown\n`);
    port.exit(FORCED_EXIT_CODE);
  };

  for (const signal of signals) port.onSignal(signal, () => handle(signal));
}

/** The port bound to this OS process. */
export function processShutdownPort(close: () => Promise<void>): ShutdownPort {
  return {
    onSignal: (signal, listener) => void process.on(signal, listener),
    close,
    killHarnesses: () => void killTrackedSpawns(),
    exit: (code) => process.exit(code),
    write: (text) => void process.stdout.write(text),
    now: () => performance.now(),
  };
}
