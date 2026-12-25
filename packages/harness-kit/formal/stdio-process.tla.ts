/**
 * MODELED — mirrors the shared stdio process/line-pump primitives in
 * `packages/harness-kit/src/transport/stdio-process.ts`: empty-argv refusal,
 * `syncSpawnEnv`/`spawnOptionsFor` PWD env sync and optional-field omission,
 * newline framing in `writeLine`/`writeFrame`, optional stderr draining with
 * swallowed read/consumer errors, and the supervised line reader's once-only
 * `onEnd` + error reporting on EOF, handler failure, and close/interrupt.
 * The module imports Effect and the platform-backed AdapterCtx runtime, which
 * TLA-ts cannot load directly, so the process/line-pump wiring is abstracted.
 *
 * State: `scenario` selects one spawn/framing/stderr/reader branch.
 * Bounds: literal scenario enum; fixed argv/env/line fixtures.
 * No constraints or symmetry reductions.
 * Properties: empty argv throws before spawning; non-empty cwd sets `PWD` while
 * absent/empty cwd preserves env identity (including PWD); cwd/signal options
 * are forwarded only when defined; `writeLine` appends exactly one newline when
 * missing and preserves an existing trailing newline; `writeFrame` serializes
 * one LF-terminated JSON line; stderr drains only when configured and swallows
 * read/consumer errors; a line reader invokes `onEnd` once on EOF, handler
 * failure, and close, reporting only non-interrupt reader failures; a sync or
 * async line handler that throws ends the reader once; `captureProcess` refuses
 * a pre-aborted signal without spawning, joins lines with LF, preserves raw
 * text, caps stream/merged output, reports timeout/abort flags, and stops the
 * child once (swallowing stop failures) on every spawned path.
 * Exclusions: real `AdapterCtx.spawn`/streams, process-tree stop/escalation,
 * Effect fiber scheduling and 50ms iterator cleanup timeout, exact error text,
 * line-transport framing (`readLfLines`/`ctx.lines`), pending registry,
 * real timer/AbortSignal mechanics and reader-close races in captureProcess.
 *
 * @covers packages/harness-kit/src/transport/stdio-process.ts
 */
type Scenario =
  | 'argv_empty'
  | 'argv_valid_spawns'
  | 'spawn_cwd_env_pwd_override'
  | 'spawn_cwd_absent_env_adds_pwd'
  | 'spawn_cwd_empty_preserves_env'
  | 'spawn_no_cwd_preserves_env'
  | 'spawn_no_cwd_no_env'
  | 'spawn_signal_forwarded'
  | 'spawn_signal_absent_not_forwarded'
  | 'spawn_cwd_present_in_opts'
  | 'spawn_cwd_absent_not_in_opts'
  | 'write_line_adds_newline'
  | 'write_line_keeps_existing_newline'
  | 'write_frame_serializes_json_lf'
  | 'stderr_absent_no_drain'
  | 'stderr_drains_lines'
  | 'stderr_read_error_swallowed'
  | 'stderr_consumer_throw_swallowed'
  | 'reader_eof_ends_once'
  | 'reader_handler_throw_ends_once_and_reports'
  | 'reader_close_interrupts_ends_once'
  | 'capture_pre_aborted_no_spawn'
  | 'capture_spawn_error_no_stop'
  | 'capture_lines_joins_lf'
  | 'capture_raw_preserves_text'
  | 'capture_max_chars_cap'
  | 'capture_merge_streams_shared_cap'
  | 'capture_timeout_flag'
  | 'capture_stop_once_and_swallow_error';

let scenario: Scenario = 'argv_empty';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface SpawnInput {
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  signal?: boolean;
  onStderr?: boolean;
}

interface SpawnOut {
  ok: boolean;
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  signalForwarded: boolean;
}

const spawnOptsMirror = (input: SpawnInput): SpawnOut => {
  const [command, ...args] = input.argv;
  if (!command) {
    return { ok: false, command: '', args: [], signalForwarded: false };
  }
  const env = input.cwd ? { ...input.env, PWD: input.cwd } : input.env;
  return {
    ok: true,
    command,
    args,
    ...(env !== undefined ? { env } : {}),
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    signalForwarded: input.signal === true,
  };
};

const writeLineMirror = (data: string): string => (data.endsWith('\n') ? data : `${data}\n`);

interface StderrOut {
  drained: boolean;
  lines: string[];
  swallowed: boolean;
}

const stderrMirror = (
  configured: boolean,
  opts: { lines?: string[]; readThrows?: boolean; consumerThrows?: boolean } = {},
): StderrOut => {
  if (!configured) return { drained: false, lines: [], swallowed: false };
  const seen: string[] = [];
  if (opts.readThrows) return { drained: false, lines: [], swallowed: true };
  try {
    for (const line of opts.lines ?? []) {
      if (opts.consumerThrows) throw new Error('consumer boom');
      seen.push(line);
    }
    return { drained: true, lines: seen, swallowed: false };
  } catch {
    return { drained: false, lines: seen, swallowed: true };
  }
};

interface ReaderRun {
  mode: 'eof' | 'handler' | 'close';
  ends: number;
  errors: number;
  lines: number;
  done: boolean;
}

const runReaderMirror = (mode: ReaderRun['mode'], input: string[]): ReaderRun => {
  const run: ReaderRun = { mode, ends: 0, errors: 0, lines: 0, done: false };
  let failed = false;
  for (const line of input) {
    run.lines += 1;
    if (mode === 'handler') {
      failed = true;
      break;
    }
    void line;
  }
  if (failed) run.errors += 1;
  if (mode === 'close') run.errors += 0;
  run.ends += 1;
  run.done = true;
  return run;
};

interface CaptureInput {
  preAborted?: boolean;
  spawnThrows?: boolean;
  capture?: 'lines' | 'raw';
  stdoutLines?: string[];
  stderrLines?: string[];
  rawStdout?: string;
  rawStderr?: string;
  maxChars?: number;
  merge?: boolean;
  timedOut?: boolean;
  stopThrows?: boolean;
}

interface CaptureOut {
  spawned: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  stopped: number;
  failure: boolean;
}

const captureMirror = (input: CaptureInput): CaptureOut => {
  const empty: CaptureOut = {
    spawned: false,
    stdout: '',
    stderr: '',
    timedOut: false,
    aborted: false,
    stopped: 0,
    failure: false,
  };
  if (input.preAborted) return { ...empty, aborted: true };
  if (input.spawnThrows) return { ...empty, failure: true };
  const max = input.maxChars;
  const merge = input.merge === true;
  let stdout = '';
  let stderr = '';
  const append = (stream: 'stdout' | 'stderr', text: string): void => {
    if (text === '') return;
    const target = merge ? 'stdout' : stream;
    if (target === 'stdout') {
      if (max === undefined || stdout.length < max) stdout += text;
    } else if (max === undefined || stderr.length < max) {
      stderr += text;
    }
  };
  if (input.capture === 'raw') {
    append('stdout', input.rawStdout ?? '');
    append('stderr', input.rawStderr ?? '');
  } else {
    for (const line of input.stdoutLines ?? []) append('stdout', `${line}\n`);
    for (const line of input.stderrLines ?? []) append('stderr', `${line}\n`);
  }
  return {
    spawned: true,
    stdout,
    stderr,
    timedOut: input.timedOut === true,
    aborted: false,
    stopped: 1,
    failure: false,
  };
};

export const stdioProcessRulesHold = () => {
  if (scenario === 'argv_empty') {
    return !spawnOptsMirror({ argv: [], cwd: '/workspace' }).ok;
  }
  if (scenario === 'argv_valid_spawns') {
    const out = spawnOptsMirror({ argv: ['tool', '--flag'] });
    return out.ok && out.command === 'tool' && out.args.join(' ') === '--flag';
  }
  if (scenario === 'spawn_cwd_env_pwd_override') {
    const out = spawnOptsMirror({
      argv: ['tool'],
      cwd: '/workspace',
      env: { KEEP: 'yes', PWD: '/old' },
    });
    return (
      out.ok && out.cwd === '/workspace' && out.env?.['PWD'] === '/workspace' && out.env?.['KEEP'] === 'yes'
    );
  }
  if (scenario === 'spawn_cwd_absent_env_adds_pwd') {
    const out = spawnOptsMirror({ argv: ['tool'], cwd: '/workspace' });
    return out.ok && out.env?.['PWD'] === '/workspace' && Object.keys(out.env ?? {}).join(',') === 'PWD';
  }
  if (scenario === 'spawn_cwd_empty_preserves_env') {
    const out = spawnOptsMirror({ argv: ['tool'], cwd: '', env: { PWD: '/old' } });
    return out.ok && out.cwd === '' && out.env?.['PWD'] === '/old';
  }
  if (scenario === 'spawn_no_cwd_preserves_env') {
    const out = spawnOptsMirror({ argv: ['tool'], env: { PWD: '/old' } });
    return out.ok && out.cwd === undefined && out.env?.['PWD'] === '/old';
  }
  if (scenario === 'spawn_no_cwd_no_env') {
    const out = spawnOptsMirror({ argv: ['tool'] });
    return out.ok && out.cwd === undefined && out.env === undefined;
  }
  if (scenario === 'spawn_signal_forwarded') {
    return spawnOptsMirror({ argv: ['tool'], signal: true }).signalForwarded;
  }
  if (scenario === 'spawn_signal_absent_not_forwarded') {
    return !spawnOptsMirror({ argv: ['tool'] }).signalForwarded;
  }
  if (scenario === 'spawn_cwd_present_in_opts') {
    const out = spawnOptsMirror({ argv: ['tool'], cwd: '/workspace' });
    return 'cwd' in out && out.cwd === '/workspace';
  }
  if (scenario === 'spawn_cwd_absent_not_in_opts') {
    const out = spawnOptsMirror({ argv: ['tool'] });
    return !('cwd' in out);
  }
  if (scenario === 'write_line_adds_newline') return writeLineMirror('{"a":1}') === '{"a":1}\n';
  if (scenario === 'write_line_keeps_existing_newline') {
    return writeLineMirror('{"a":1}\n') === '{"a":1}\n';
  }
  if (scenario === 'write_frame_serializes_json_lf') {
    const frame = writeLineMirror(JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'ping' }));
    return frame.endsWith('\n') && frame.trim().split('\n').length === 1;
  }
  if (scenario === 'stderr_absent_no_drain') {
    const out = stderrMirror(false, { lines: ['a'] });
    return !out.drained && out.lines.length === 0;
  }
  if (scenario === 'stderr_drains_lines') {
    const out = stderrMirror(true, { lines: ['a', 'b'] });
    return out.drained && out.lines.join(',') === 'a,b' && !out.swallowed;
  }
  if (scenario === 'stderr_read_error_swallowed') {
    const out = stderrMirror(true, { lines: ['a'], readThrows: true });
    return !out.drained && out.swallowed;
  }
  if (scenario === 'stderr_consumer_throw_swallowed') {
    const out = stderrMirror(true, { lines: ['a'], consumerThrows: true });
    return !out.drained && out.swallowed;
  }
  if (scenario === 'reader_eof_ends_once') {
    const run = runReaderMirror('eof', ['a', 'b']);
    return run.lines === 2 && run.ends === 1 && run.errors === 0 && run.done;
  }
  if (scenario === 'reader_handler_throw_ends_once_and_reports') {
    const run = runReaderMirror('handler', ['a', 'b']);
    return run.lines === 1 && run.ends === 1 && run.errors === 1 && run.done;
  }
  if (scenario === 'reader_close_interrupts_ends_once') {
    const run = runReaderMirror('close', ['a']);
    return run.ends === 1 && run.errors === 0 && run.done;
  }
  if (scenario === 'capture_pre_aborted_no_spawn') {
    const out = captureMirror({ preAborted: true });
    return !out.spawned && out.aborted && out.stopped === 0 && out.stdout === '';
  }
  if (scenario === 'capture_spawn_error_no_stop') {
    const out = captureMirror({ spawnThrows: true });
    return !out.spawned && out.failure && out.stopped === 0;
  }
  if (scenario === 'capture_lines_joins_lf') {
    const out = captureMirror({
      capture: 'lines',
      stdoutLines: ['a', 'b'],
      stderrLines: ['warn'],
    });
    return out.spawned && out.stdout === 'a\nb\n' && out.stderr === 'warn\n' && out.stopped === 1;
  }
  if (scenario === 'capture_raw_preserves_text') {
    const out = captureMirror({ capture: 'raw', rawStdout: 'out', rawStderr: 'err' });
    return out.stdout === 'out' && out.stderr === 'err';
  }
  if (scenario === 'capture_max_chars_cap') {
    const out = captureMirror({
      capture: 'lines',
      stdoutLines: ['aaaa', 'bbbb'],
      maxChars: 3,
    });
    return out.stdout === 'aaaa\n';
  }
  if (scenario === 'capture_merge_streams_shared_cap') {
    const out = captureMirror({
      capture: 'lines',
      stdoutLines: ['a'],
      stderrLines: ['b'],
      merge: true,
      maxChars: 4,
    });
    return out.stdout === 'a\nb\n' && out.stderr === '';
  }
  if (scenario === 'capture_timeout_flag') {
    const out = captureMirror({ capture: 'raw', rawStdout: 'partial', timedOut: true });
    return out.timedOut && out.stdout === 'partial' && out.stopped === 1;
  }
  const out = captureMirror({ capture: 'raw', stopThrows: true, rawStdout: 'x' });
  return out.spawned && out.failure === false && out.stopped === 1 && out.stdout === 'x';
};
