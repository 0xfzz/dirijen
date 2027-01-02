/**
 * Stop-signal policy: one signal closes gracefully, a deliberate second one kills
 * the harness trees and exits 130. Real signals and processes are exercised in
 * `crash-recovery.test.ts`.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  FORCED_EXIT_CODE,
  installShutdownHandlers,
  type ShutdownPort,
  SIGNAL_ECHO_WINDOW_MS,
} from '../src/server/shutdown.ts';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** A host whose `close()` settles only when the test says so. */
function fakeHost() {
  const listeners = new Map<NodeJS.Signals, () => void>();
  const calls: string[] = [];
  let clock = 0;
  let finishClose = (): void => undefined;
  const port: ShutdownPort = {
    onSignal: (signal, listener) => void listeners.set(signal, listener),
    close: () => {
      calls.push('close');
      return new Promise<void>((resolve) => {
        finishClose = resolve;
      });
    },
    killHarnesses: () => void calls.push('kill'),
    exit: (code) => void calls.push(`exit ${code}`),
    write: () => undefined,
    now: () => clock,
  };
  installShutdownHandlers(SIGNALS, port);
  return {
    calls,
    finishClose: () => finishClose(),
    send(signal: NodeJS.Signals, afterMs: number) {
      clock += afterMs;
      listeners.get(signal)?.();
    },
  };
}

test('the first signal closes and exits 0 once closing finishes', async () => {
  const host = fakeHost();
  host.send('SIGINT', 0);
  assert.deepEqual(host.calls, ['close']);
  host.finishClose();
  await Promise.resolve();
  assert.deepEqual(host.calls, ['close', 'exit 0']);
});

test('a second signal kills the harnesses before exiting 130', () => {
  const host = fakeHost();
  host.send('SIGINT', 0);
  host.send('SIGTERM', SIGNAL_ECHO_WINDOW_MS);
  assert.deepEqual(host.calls, ['close', 'kill', `exit ${FORCED_EXIT_CODE}`]);
  assert.equal(FORCED_EXIT_CODE, 130);
});

test('an echo of the first signal and a repeated hangup do not force', () => {
  const host = fakeHost();
  host.send('SIGHUP', 0);
  host.send('SIGINT', SIGNAL_ECHO_WINDOW_MS - 1);
  host.send('SIGHUP', 10_000);
  assert.deepEqual(host.calls, ['close']);
});

test('property: close starts once; force happens exactly on the first deliberate repeat', async () => {
  const event = fc.record({
    signal: fc.constantFrom(...SIGNALS),
    afterMs: fc.constantFrom(0, 1, SIGNAL_ECHO_WINDOW_MS - 1, SIGNAL_ECHO_WINDOW_MS, 5000),
  });
  await fc.assert(
    fc.property(fc.array(event, { minLength: 1, maxLength: 8 }), (events) => {
      const host = fakeHost();
      let sinceFirst = 0;
      let forced = false;
      for (const [index, { signal, afterMs }] of events.entries()) {
        host.send(signal, afterMs);
        if (index === 0) continue;
        sinceFirst += afterMs;
        forced = signal !== 'SIGHUP' && sinceFirst >= SIGNAL_ECHO_WINDOW_MS;
        if (forced) break; // a real process is gone here
      }
      assert.deepEqual(host.calls, forced ? ['close', 'kill', `exit ${FORCED_EXIT_CODE}`] : ['close']);
    }),
  );
});
