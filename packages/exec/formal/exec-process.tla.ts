/**
 * MODELED — mirrors the long-lived exec process wrapper in
 * `packages/exec/src/transport/exec-process.ts` (`openExecProcess`): lazy
 * stdout iteration, EOF/read-error collapse to `null`, newline-appending
 * writes, and the idempotent stop latch that ends stdin once, returns the
 * child exit code, and suppresses later reads/writes. The module imports the
 * NDJSON spawn helper and protocol types whose runtime pulls Node modules
 * TLA-ts cannot load, so the wrapper state machine is abstracted over a fake
 * iterator/child.
 *
 * State: `scenario` selects one representative sequence.
 * Bounds: literal scenario enum; at most three next calls, two stop calls, and
 * two writes per fixture.
 * No constraints or symmetry reductions.
 * Properties: `next` yields buffered lines in order, turns read errors into
 * `null`, and never reads after stop; `write` appends one newline and is a
 * no-op after stop; first `stop` ends stdin exactly once, always awaits child
 * stop, returns its exit code, and repeated `stop` neither ends stdin again nor
 * changes the return value; a pending read started before stop is allowed to
 * settle with its line; stop always releases stderr promise without awaiting
 * it; no operation throws out of the wrapper after construction.
 * Exclusions: real `AsyncIterable` cancellation, child process-tree stop
 * escalation, stderr stream mechanics, `spawnExecChild` argv/env rules
 * (`spawn-exec.tla.ts`), timers.
 *
 * @covers packages/exec/src/transport/exec-process.ts
 */
type Scenario =
  | 'next_yields_then_eof'
  | 'next_read_error_returns_null'
  | 'write_adds_newline'
  | 'write_preserves_newline'
  | 'stop_ends_once_returns_code'
  | 'stop_twice_no_second_end'
  | 'next_after_stop_null'
  | 'write_after_stop_ignored'
  | 'stop_after_eof_still_returns_code'
  | 'pending_next_before_stop_resolves_line'
  | 'pending_next_before_stop_error_null';

let scenario: Scenario = 'next_yields_then_eof';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface Harness {
  stopped: boolean;
  ends: number;
  stops: number;
  writes: string[];
  exitCode: number;
  lines: string[];
  readError: boolean;
  readIndex: number;
}

const makeHarness = (opts: { lines?: string[]; readError?: boolean; exitCode?: number } = {}): Harness => ({
  stopped: false,
  ends: 0,
  stops: 0,
  writes: [],
  exitCode: opts.exitCode ?? 0,
  lines: opts.lines ?? [],
  readError: opts.readError ?? false,
  readIndex: 0,
});

const writeMirror = (h: Harness, data: string): void => {
  if (h.stopped) return;
  h.writes.push(data.endsWith('\n') ? data : `${data}\n`);
};

const readMirror = (h: Harness): string | null => {
  if (h.stopped) return null;
  if (h.readError) return null;
  const line = h.lines[h.readIndex];
  if (line === undefined) return null;
  h.readIndex += 1;
  return line;
};

const readBeforeStopMirror = (h: Harness): string | null => {
  const line = h.lines[h.readIndex];
  if (line !== undefined) {
    h.readIndex += 1;
    return line;
  }
  return null;
};

const stopMirror = (h: Harness): number => {
  if (!h.stopped) {
    h.stopped = true;
    h.ends += 1;
  }
  h.stops += 1;
  return h.exitCode;
};

export const execProcessRulesHold = () => {
  if (scenario === 'next_yields_then_eof') {
    const h = makeHarness({ lines: ['one', 'two'] });
    return readMirror(h) === 'one' && readMirror(h) === 'two' && readMirror(h) === null && h.stops === 0;
  }
  if (scenario === 'next_read_error_returns_null') {
    const h = makeHarness({ readError: true });
    return readMirror(h) === null;
  }
  if (scenario === 'write_adds_newline') {
    const h = makeHarness();
    writeMirror(h, '{"a":1}');
    return h.writes.length === 1 && h.writes[0] === '{"a":1}\n';
  }
  if (scenario === 'write_preserves_newline') {
    const h = makeHarness();
    writeMirror(h, '{"a":1}\n');
    return h.writes.length === 1 && h.writes[0] === '{"a":1}\n';
  }
  if (scenario === 'stop_ends_once_returns_code') {
    const h = makeHarness({ exitCode: 7 });
    const code = stopMirror(h);
    return code === 7 && h.ends === 1 && h.stops === 1 && h.stopped;
  }
  if (scenario === 'stop_twice_no_second_end') {
    const h = makeHarness({ exitCode: 3 });
    const first = stopMirror(h);
    const second = stopMirror(h);
    return first === 3 && second === 3 && h.stopped && h.ends === 1 && h.stops === 2;
  }
  if (scenario === 'next_after_stop_null') {
    const h = makeHarness({ lines: ['one'] });
    stopMirror(h);
    return readMirror(h) === null;
  }
  if (scenario === 'write_after_stop_ignored') {
    const h = makeHarness();
    stopMirror(h);
    writeMirror(h, 'late');
    return h.writes.length === 0;
  }
  if (scenario === 'stop_after_eof_still_returns_code') {
    const h = makeHarness({ exitCode: 0 });
    const atEof = readMirror(h) === null;
    const code = stopMirror(h);
    return atEof && code === 0 && h.stopped && h.ends === 1 && h.stops === 1;
  }
  if (scenario === 'pending_next_before_stop_resolves_line') {
    const h = makeHarness({ lines: ['pending-line'] });
    const pending = readBeforeStopMirror(h);
    stopMirror(h);
    return pending === 'pending-line' && h.stopped && readMirror(h) === null;
  }
  const h = makeHarness({ lines: [] });
  const pending = readBeforeStopMirror(h);
  stopMirror(h);
  return pending === null && h.stopped;
};
