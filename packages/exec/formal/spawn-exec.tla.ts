/**
 * MODELED — mirrors the shared exec process primitives in
 * `packages/exec/src/transport/spawn-exec.ts` (`spawnExecChild` delegating to
 * `@dirijen/harness-kit`'s shared stdio process helper and `safeMapLine`). The module imports `@dirijen/protocol/adapter`, whose runtime
 * dependencies pull Node/platform modules TLA-ts cannot load, so the spawn
 * wiring and line-mapper failure boundary are abstracted over fixtures.
 *
 * State: `scenario` selects one spawn/write/stderr/map branch.
 * Bounds: literal scenario enum; fixed argv/env/cwd/line fixtures.
 * No constraints or symmetry reductions.
 * Properties: empty argv fails before spawning; spawning forwards command/args,
 * cwd, signal, and env with `PWD` overriding only when cwd is non-empty; an
 * empty cwd does not overwrite PWD; non-empty cwd with absent env still yields
 * `{ PWD }`; `writeLine` appends exactly one newline when missing and preserves
 * an existing trailing newline; stderr draining runs only when `onStderr` is
 * supplied and swallows a throwing consumer/iterator; `safeMapLine` returns
 * mapper events on success and wraps sync or async mapper failures into a `raw`
 * event carrying the original line and `String(error)`; no error escapes
 * `safeMapLine`.
 * Exclusions: real `AdapterCtx.spawn`, process-tree stop, stream backpressure,
 * JS microtask timing, exact `DirijenError` code/text for empty argv.
 *
 * @covers packages/exec/src/transport/spawn-exec.ts
 */
type Scenario =
  | 'spawn_empty_argv'
  | 'spawn_cwd_env_pwd_override'
  | 'spawn_cwd_absent_env_adds_pwd'
  | 'spawn_cwd_empty_preserves_env'
  | 'spawn_no_cwd_preserves_env'
  | 'spawn_no_cwd_no_env'
  | 'spawn_signal_forwarded'
  | 'write_adds_newline'
  | 'write_keeps_single_newline'
  | 'stderr_not_configured_no_drain'
  | 'stderr_drains_lines'
  | 'stderr_read_error_swallowed'
  | 'stderr_consumer_throw_swallowed'
  | 'map_sync_ok'
  | 'map_async_ok'
  | 'map_sync_throw_wraps_raw'
  | 'map_async_throw_wraps_raw';

let scenario: Scenario = 'spawn_empty_argv';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface SpawnSetup {
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  signal?: boolean;
}

interface SpawnOut {
  ok: boolean;
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
  signalForwarded: boolean;
}

const spawnMirror = (setup: SpawnSetup): SpawnOut => {
  const [command, ...args] = setup.argv;
  if (!command) {
    return { ok: false, command: '', args: [], signalForwarded: false };
  }
  const env = setup.cwd ? { ...setup.env, PWD: setup.cwd } : setup.env;
  return {
    ok: true,
    command,
    args,
    ...(env !== undefined ? { env } : {}),
    ...(setup.cwd !== undefined ? { cwd: setup.cwd } : {}),
    signalForwarded: setup.signal === true,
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

const mapMirror = (
  mode: 'sync_ok' | 'async_ok' | 'sync_throw' | 'async_throw',
  line: string,
): { events: Array<Record<string, unknown>>; escaped: boolean } => {
  if (mode === 'sync_ok') return { events: [{ type: 'text.delta', text: line }], escaped: false };
  if (mode === 'async_ok') {
    return { events: [{ type: 'turn.completed', stopReason: 'end_turn' }], escaped: false };
  }
  const error = mode === 'sync_throw' ? 'Error: sync boom' : 'Error: async boom';
  return {
    events: [{ type: 'raw', transport: 'exec', payload: { unmappable: line, error } }],
    escaped: false,
  };
};

export const spawnExecRulesHold = () => {
  if (scenario === 'spawn_empty_argv') {
    return !spawnMirror({ argv: [], cwd: '/workspace' }).ok;
  }
  if (scenario === 'spawn_cwd_env_pwd_override') {
    const out = spawnMirror({
      argv: ['tool', '--flag'],
      cwd: '/workspace',
      env: { KEEP: 'yes', PWD: '/old' },
    });
    return (
      out.ok &&
      out.command === 'tool' &&
      out.args.join(' ') === '--flag' &&
      out.cwd === '/workspace' &&
      out.env?.['PWD'] === '/workspace' &&
      out.env?.['KEEP'] === 'yes'
    );
  }
  if (scenario === 'spawn_cwd_absent_env_adds_pwd') {
    const out = spawnMirror({ argv: ['tool'], cwd: '/workspace' });
    return out.ok && out.env?.['PWD'] === '/workspace' && Object.keys(out.env ?? {}).join(',') === 'PWD';
  }
  if (scenario === 'spawn_cwd_empty_preserves_env') {
    const out = spawnMirror({ argv: ['tool'], cwd: '', env: { PWD: '/old' } });
    return out.ok && out.cwd === '' && out.env?.['PWD'] === '/old';
  }
  if (scenario === 'spawn_no_cwd_preserves_env') {
    const out = spawnMirror({ argv: ['tool'], env: { PWD: '/old' } });
    return out.ok && out.cwd === undefined && out.env?.['PWD'] === '/old';
  }
  if (scenario === 'spawn_no_cwd_no_env') {
    const out = spawnMirror({ argv: ['tool'] });
    return out.ok && out.cwd === undefined && out.env === undefined;
  }
  if (scenario === 'spawn_signal_forwarded') {
    const out = spawnMirror({ argv: ['tool'], signal: true });
    return out.ok && out.signalForwarded;
  }
  if (scenario === 'write_adds_newline') return writeLineMirror('{"a":1}') === '{"a":1}\n';
  if (scenario === 'write_keeps_single_newline') return writeLineMirror('{"a":1}\n') === '{"a":1}\n';
  if (scenario === 'stderr_not_configured_no_drain') {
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
  if (scenario === 'map_sync_ok') {
    const out = mapMirror('sync_ok', 'line');
    return !out.escaped && out.events[0]?.['type'] === 'text.delta' && out.events[0]?.['text'] === 'line';
  }
  if (scenario === 'map_async_ok') {
    const out = mapMirror('async_ok', 'line');
    return !out.escaped && out.events[0]?.['type'] === 'turn.completed';
  }
  if (scenario === 'map_sync_throw_wraps_raw') {
    const out = mapMirror('sync_throw', 'raw-line');
    const payload = out.events[0]?.['payload'] as Record<string, unknown> | undefined;
    return (
      !out.escaped &&
      out.events[0]?.['type'] === 'raw' &&
      payload?.['unmappable'] === 'raw-line' &&
      payload?.['error'] === 'Error: sync boom'
    );
  }
  const out = mapMirror('async_throw', 'raw-line');
  const payload = out.events[0]?.['payload'] as Record<string, unknown> | undefined;
  return (
    !out.escaped &&
    out.events[0]?.['type'] === 'raw' &&
    payload?.['unmappable'] === 'raw-line' &&
    payload?.['error'] === 'Error: async boom'
  );
};
