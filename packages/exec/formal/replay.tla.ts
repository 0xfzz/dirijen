/**
 * MODELED — mirrors the `replayMapLine` / `REPLAY_ATTENTION` seam in
 * `packages/exec/src/adapters/replay.ts`: replay compiles the exact runtime
 * rule engine through the shared `compileRulesForSpec` wiring with a
 * non-interactive attention binding (`canAsk: false`, `interactive: false`,
 * `onNoAnswer: deny`), forwards optional cwd/resume and side-band callbacks
 * (commands/mcp/usage/quota/control/tools), defaults NDJSON vs text stream
 * format, and returns a line mapper that forwards replies to `onReply`. The
 * module imports `./common.ts` -> `@dirijen/harness-kit` whose Node/platform
 * dependencies TLA-ts cannot load, so the wiring is replicated.
 *
 * State: `scenario` selects one representative replay configuration/event.
 * Bounds: literal scenario enum; fixed line/spec fixtures.
 * No constraints or symmetry reductions.
 * Properties: `REPLAY_ATTENTION` can never ask, is non-interactive, and denies
 * when nobody answers; replay uses the shared spec-wiring mirror (same
 * `streamFormat ?? 'ndjson'`, structured flag from attention, and undefined
 * hooks omitted / present hooks forwarded including tools) and text framing
 * emits `text.delta`; optional callbacks and cwd/resume are omitted when
 * undefined and forwarded verbatim when present;
 * non-structured permission asks become `raw`; control asks still encode a
 * reply through `onReply`; drops emit only side-band events; unparseable lines
 * become `raw` even with side-band callbacks.
 * Exclusions: full rule-engine branches (`compile-rules.tla.ts`), async
 * mapper timing, process I/O, `safeMapLine` wrapping (`spawn-exec.tla.ts`).
 *
 * @covers packages/exec/src/adapters/replay.ts
 */
type Scenario =
  | 'attention_shape'
  | 'format_default_ndjson'
  | 'format_text'
  | 'structured_flag_from_attention'
  | 'options_omitted'
  | 'options_forwarded'
  | 'permission_ask_unstructured_raw'
  | 'control_ask_replies'
  | 'drop_with_usage_sideband'
  | 'bad_json_raw';

let scenario: Scenario = 'attention_shape';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const REPLAY_ATTENTION = {
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
} as const;

interface ReplaySpec {
  streamFormat?: 'ndjson' | 'text';
  attention?: { structured?: boolean };
  commands?: boolean;
  mcp?: boolean;
  usage?: boolean;
  quota?: boolean;
  control?: { ask: boolean; reply: (outcome: string) => unknown };
  tools?: boolean;
}

interface CompileOpts {
  format: 'ndjson' | 'text';
  structured: boolean;
  attention: typeof REPLAY_ATTENTION;
  cwd?: string;
  resume?: string;
  commands?: boolean;
  mcp?: boolean;
  usage?: boolean;
  quota?: boolean;
  control?: { ask: boolean; reply: (outcome: string) => unknown };
  tools?: boolean;
}

const compileForSpecMirror = (spec: ReplaySpec, opts: { cwd?: string; resume?: string }): CompileOpts => ({
  format: spec.streamFormat ?? 'ndjson',
  structured: spec.attention?.structured === true,
  attention: REPLAY_ATTENTION,
  ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
  ...(opts.resume !== undefined ? { resume: opts.resume } : {}),
  ...(spec.commands !== undefined ? { commands: spec.commands } : {}),
  ...(spec.mcp !== undefined ? { mcp: spec.mcp } : {}),
  ...(spec.usage !== undefined ? { usage: spec.usage } : {}),
  ...(spec.quota !== undefined ? { quota: spec.quota } : {}),
  ...(spec.control !== undefined ? { control: spec.control } : {}),
  ...(spec.tools !== undefined ? { tools: spec.tools } : {}),
});

const sideband = (spec: ReplaySpec, payload: Record<string, unknown>): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = [];
  if (spec.commands) out.push({ type: 'commands', count: Number(payload['cmdCount'] ?? 0) });
  if (spec.mcp) out.push({ type: 'mcp.servers', count: Number(payload['mcpCount'] ?? 0) });
  if (spec.usage) out.push({ type: 'usage', contextTokens: Number(payload['contextTokens'] ?? 0) });
  if (spec.quota) out.push({ type: 'quota', label: payload['quotaLabel'] ?? 'q' });
  return out;
};

const mapReplayMirror = (
  spec: ReplaySpec,
  opts: { cwd?: string; resume?: string },
  line: string,
  replies: string[],
): Array<Record<string, unknown>> => {
  const compile = compileForSpecMirror(spec, opts);
  if (compile.format === 'text') return line.trim() ? [{ type: 'text.delta', text: line }] : [];
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    return [{ type: 'raw', transport: 'exec', payload: line }];
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return [{ type: 'raw', transport: 'exec', payload }];
  }
  const record = payload as Record<string, unknown>;
  if (record['type'] === 'permission_request') {
    if (!compile.structured || !compile.attention.canAsk) {
      return [{ type: 'raw', transport: 'exec', payload }];
    }
    return [];
  }
  if (compile.control?.ask && record['controlAsk'] === true) {
    replies.push(JSON.stringify(compile.control.reply('rejected')));
    return [];
  }
  if (record['type'] === 'drop') return sideband(spec, record);
  if (record['type'] === 'text')
    return [{ type: 'text.delta', text: record['text'] }, ...sideband(spec, record)];
  return [{ type: 'raw', transport: 'exec', payload }, ...sideband(spec, record)];
};

export const replayRulesHold = () => {
  if (scenario === 'attention_shape') {
    return (
      REPLAY_ATTENTION.canAsk === false &&
      REPLAY_ATTENTION.interactive === false &&
      REPLAY_ATTENTION.onNoAnswer === 'deny'
    );
  }
  if (scenario === 'format_default_ndjson') {
    const c = compileForSpecMirror({}, {});
    return c.format === 'ndjson' && c.structured === false && c.cwd === undefined && c.resume === undefined;
  }
  if (scenario === 'format_text') {
    const c = compileForSpecMirror({ streamFormat: 'text' }, {});
    const events = mapReplayMirror({ streamFormat: 'text' }, {}, 'plain words', []);
    return (
      c.format === 'text' &&
      events.length === 1 &&
      events[0]?.['type'] === 'text.delta' &&
      events[0]?.['text'] === 'plain words'
    );
  }
  if (scenario === 'structured_flag_from_attention') {
    return (
      compileForSpecMirror({ attention: { structured: true } }, {}).structured === true &&
      compileForSpecMirror({ attention: { structured: false } }, {}).structured === false &&
      compileForSpecMirror({ attention: {} }, {}).structured === false
    );
  }
  if (scenario === 'options_omitted') {
    const c = compileForSpecMirror({}, {});
    return !('cwd' in c) && !('resume' in c) && !('commands' in c) && !('control' in c) && !('tools' in c);
  }
  if (scenario === 'options_forwarded') {
    const reply = (outcome: string) => ({ reply: outcome });
    const c = compileForSpecMirror(
      { commands: true, mcp: true, usage: true, quota: true, control: { ask: true, reply }, tools: true },
      { cwd: '/workspace', resume: 'r1' },
    );
    return (
      c.cwd === '/workspace' &&
      c.resume === 'r1' &&
      c.commands === true &&
      c.mcp === true &&
      c.usage === true &&
      c.quota === true &&
      c.control?.ask === true &&
      c.control.reply('rejected') !== undefined &&
      c.tools === true
    );
  }
  if (scenario === 'permission_ask_unstructured_raw') {
    const events = mapReplayMirror({}, {}, JSON.stringify({ type: 'permission_request' }), []);
    return events.length === 1 && events[0]?.['type'] === 'raw';
  }
  if (scenario === 'control_ask_replies') {
    const replies: string[] = [];
    const events = mapReplayMirror(
      { control: { ask: true, reply: (outcome) => ({ type: 'control_response', outcome }) } },
      {},
      JSON.stringify({ controlAsk: true }),
      replies,
    );
    return (
      events.length === 0 &&
      replies.length === 1 &&
      replies[0] === JSON.stringify({ type: 'control_response', outcome: 'rejected' })
    );
  }
  if (scenario === 'drop_with_usage_sideband') {
    const events = mapReplayMirror(
      { usage: true, quota: true },
      {},
      JSON.stringify({ type: 'drop', contextTokens: 5, quotaLabel: 'weekly' }),
      [],
    );
    return (
      events.length === 2 &&
      events[0]?.['type'] === 'usage' &&
      events[0]?.['contextTokens'] === 5 &&
      events[1]?.['type'] === 'quota' &&
      events[1]?.['label'] === 'weekly'
    );
  }
  const events = mapReplayMirror({ usage: true }, {}, '{bad', []);
  return events.length === 1 && events[0]?.['type'] === 'raw' && events[0]?.['payload'] === '{bad';
};
