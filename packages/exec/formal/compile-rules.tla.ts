/**
 * MODELED — mirrors the shared exec line-rule engine in
 * `packages/exec/src/adapters/common/rules.ts` (`compileRulesForSpec`,
 * `compileRules`, `draftFromLine`, `assignNested`, and the `settle` attention
 * bridge). The module imports `@dirijen/harness-kit`/protocol whose Node/platform
 * imports TLA-ts cannot load, so representative inputs over the real decision
 * tree are reproduced here. Used by every exec-spec wrapper.
 *
 * State: `scenario` selects one representative input/sequence.
 * Bounds: 31 representative branches covering parse failures, permission and
 * native-control asks, fallback answers, drop/sideband rules, session.started
 * latch/fallback/nested fields/undefined fields, invalid event type, raw
 * fallback, rule ordering, and unified spec rule compilation: streamFormat
 * defaulting/text framing, structured attention, side-band/tool hook forwarding
 * with undefined hooks omitted, turn cwd/resume forwarding, long-lived session
 * resume fallback, and exec/replay/session path consistency.
 * No constraints or symmetry reductions.
 * Properties: malformed/non-object lines become raw; unstructured asks stay raw;
 * structured asks route through onRequest or answer with the harness fallback
 * and write exactly one reply; native control asks use the spec reply encoder
 * and acks are dropped; drop rules emit only sideband events; session.started
 * fires at most once per mapper and fills sessionId fallback; nested fields set
 * only defined leaves; unknown/invalid events become raw with sideband intact;
 * first matching rule wins; `compileRulesForSpec` reads `spec.streamFormat ??
 * 'ndjson'`, derives structured attention from the spec, forwards spec side-band
 * hooks (commands/mcp/usage/quota/control/tools) and turn cwd/resume only when
 * defined, and all three exec paths compile identical framing/wiring.
 * Exclusions: real spec rule tables (`adapter-*` models), tool normalization
 * internals, async safeMapLine wrapping, process I/O, answer encoding specifics.
 *
 * @covers packages/exec/src/adapters/common/rules.ts
 */
type Scenario =
  | 'text_blank'
  | 'text_line'
  | 'bad_json'
  | 'non_object'
  | 'perm_unstructured'
  | 'perm_cannot_ask'
  | 'perm_no_handler'
  | 'perm_default_deny'
  | 'perm_default_allow'
  | 'perm_on_request'
  | 'native_ask'
  | 'control_ack'
  | 'drop_sideband'
  | 'first_init'
  | 'second_init_sideband'
  | 'init_fallback_resume'
  | 'init_fallback_cwd'
  | 'init_fallback_unknown'
  | 'nested_fields'
  | 'undefined_field_omitted'
  | 'invalid_event_type'
  | 'no_match_raw_sideband'
  | 'rule_order_first_wins'
  | 'spec_format_default_ndjson'
  | 'spec_format_text_framing'
  | 'spec_structured_from_attention'
  | 'spec_sideband_forwarded'
  | 'spec_sideband_omitted'
  | 'spec_turn_options_forwarded'
  | 'spec_session_format_text'
  | 'spec_paths_consistent';

let scenario: Scenario = 'first_init';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

interface MapState {
  sessionId?: string;
  cwd?: string;
  announced: boolean;
}

interface MapResult {
  events: Array<Record<string, unknown>>;
  replies: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const sideband = (payload: Record<string, unknown>): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = [];
  if (Array.isArray(payload['cmds'])) {
    out.push({ type: 'commands', count: payload['cmds'].length });
  }
  if (Array.isArray(payload['mcp'])) {
    out.push({ type: 'mcp.servers', count: payload['mcp'].length });
  }
  if (isRecord(payload['usageSide'])) {
    out.push({ type: 'usage', contextTokens: payload['usageSide']['contextTokens'] });
  }
  if (Array.isArray(payload['quota'])) {
    for (const q of payload['quota']) out.push({ type: 'quota', label: q });
  }
  return out;
};

const assignNested = (target: Record<string, unknown>, field: string, value: unknown): void => {
  const parts = field.split('.');
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i] as string;
    const existing = cursor[part];
    if (isRecord(existing)) {
      cursor = existing;
    } else {
      const created: Record<string, unknown> = {};
      cursor[part] = created;
      cursor = created;
    }
  }
  cursor[parts[parts.length - 1] as string] = value;
};

function mapDemo(
  line: string,
  state: MapState,
  opts: {
    format: 'ndjson' | 'text';
    structured: boolean;
    canAsk: boolean;
    hasOnRequest: boolean;
    onNoAnswer: 'allow_once' | 'reject';
    onRequestOutcome: 'approved' | 'rejected';
  },
): MapResult {
  const replies: string[] = [];
  const reply = (data: string): void => {
    replies.push(data);
  };
  if (opts.format === 'text') {
    return { events: line.trim() ? [{ type: 'text.delta', text: line }] : [], replies };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    return { events: [{ type: 'raw', transport: 'exec', payload: line }], replies };
  }
  if (!isRecord(payload)) {
    return { events: [{ type: 'raw', transport: 'exec', payload }], replies };
  }

  const settle = (encode: (outcome: string) => unknown): MapResult => {
    const onRequest = opts.structured && opts.canAsk && opts.hasOnRequest;
    const outcome = onRequest
      ? opts.onRequestOutcome
      : opts.onNoAnswer === 'allow_once'
        ? 'approved'
        : 'rejected';
    reply(JSON.stringify(encode(outcome)));
    return { events: [], replies };
  };

  if (payload['type'] === 'permission_request' || payload['type'] === 'attention_request') {
    if (!opts.structured || !opts.canAsk || !opts.hasOnRequest) {
      return { events: [{ type: 'raw', transport: 'exec', payload }], replies };
    }
    const draft = {
      ...(typeof payload['id'] === 'string' ? { id: payload['id'] } : {}),
      kind: typeof payload['kind'] === 'string' ? payload['kind'] : 'permission',
      title: typeof payload['title'] === 'string' ? payload['title'] : 'The agent needs you',
      behaviour:
        payload['behaviour'] === 'turn-ending' || payload['behaviour'] === 'blocking'
          ? payload['behaviour']
          : undefined,
    };
    return settle((outcome) => ({
      type: 'permission_response',
      id: draft['id'] ?? null,
      outcome,
    }));
  }

  if (payload['type'] === 'control_request') {
    const ask = payload['ask_kind'] === 'native';
    if (ask) {
      return settle((outcome) => ({
        type: 'control_response',
        outcome,
      }));
    }
    if (payload['ack'] === true) return { events: [], replies };
  }

  // Rule table order (first match wins). `raw` rule is last.
  if (payload['type'] === 'init') {
    const event: Record<string, unknown> = { type: 'session.started' };
    const id = str(payload['sessionId']);
    if (state.announced) return { events: sideband(payload), replies };
    state.announced = true;
    if (id !== undefined) {
      state.sessionId = id;
      event['sessionId'] = id;
    } else {
      const fallback = state.sessionId ?? state.cwd ?? 'unknown';
      event['sessionId'] = fallback;
    }
    event['cwd'] = state.cwd;
    return { events: [event, ...sideband(payload)], replies };
  }

  if (payload['type'] === 'drop') {
    return { events: sideband(payload), replies };
  }

  if (payload['type'] === 'bad_event') {
    return { events: [{ type: 'raw', transport: 'exec', payload }, ...sideband(payload)], replies };
  }

  if (payload['type'] === 'permission_event') {
    return opts.structured
      ? { events: [], replies }
      : { events: [{ type: 'raw', transport: 'exec', payload }], replies };
  }

  if (payload['type'] === 'assistant') {
    const event: Record<string, unknown> = { type: 'text.delta' };
    const fields: Array<[string, unknown]> = [
      ['text', str(payload['text'])],
      ['usage.inputTokens', typeof payload['inputTokens'] === 'number' ? payload['inputTokens'] : undefined],
      [
        'usage.outputTokens',
        typeof payload['outputTokens'] === 'number' ? payload['outputTokens'] : undefined,
      ],
    ];
    for (const [field, value] of fields) {
      if (value === undefined) continue;
      if (field.includes('.')) assignNested(event, field, value);
      else event[field] = value;
    }
    return { events: [event, ...sideband(payload)], replies };
  }

  if (payload['type'] === 'done') {
    return { events: [{ type: 'turn.completed', stopReason: 'end_turn' }, ...sideband(payload)], replies };
  }

  return { events: [{ type: 'raw', transport: 'exec', payload }, ...sideband(payload)], replies };
}

interface SpecMirror {
  streamFormat?: 'ndjson' | 'text';
  attention?: { structured?: boolean };
  commands?: boolean;
  mcp?: boolean;
  usage?: boolean;
  quota?: boolean;
  control?: boolean;
  tools?: boolean;
}

interface TurnMirror {
  attention: {
    canAsk: boolean;
    interactive: boolean;
    onNoAnswer: 'allow_once' | 'reject' | 'deny';
    hasOnRequest?: boolean;
  };
  cwd?: string;
  resume?: string;
}

interface CompileSpecOpts {
  format: 'ndjson' | 'text';
  structured: boolean;
  attention: TurnMirror['attention'];
  cwd?: string;
  resume?: string;
  commands?: boolean;
  mcp?: boolean;
  usage?: boolean;
  quota?: boolean;
  control?: boolean;
  tools?: boolean;
}

// Mirrors `compileRulesForSpec` in `src/adapters/common/rules.ts`: the one
// spec -> compileRules wiring shared by exec, long-lived session, and replay.
const compileForSpec = (spec: SpecMirror, turn: TurnMirror): CompileSpecOpts => ({
  format: spec.streamFormat ?? 'ndjson',
  structured: spec.attention?.structured === true,
  attention: turn.attention,
  ...(turn.cwd !== undefined ? { cwd: turn.cwd } : {}),
  ...(turn.resume !== undefined ? { resume: turn.resume } : {}),
  ...(spec.commands !== undefined ? { commands: spec.commands } : {}),
  ...(spec.mcp !== undefined ? { mcp: spec.mcp } : {}),
  ...(spec.usage !== undefined ? { usage: spec.usage } : {}),
  ...(spec.quota !== undefined ? { quota: spec.quota } : {}),
  ...(spec.control !== undefined ? { control: spec.control } : {}),
  ...(spec.tools !== undefined ? { tools: spec.tools } : {}),
});

type ExecPath = 'exec' | 'replay' | 'session';

const compileForPath = (
  path: ExecPath,
  spec: SpecMirror,
  turn: TurnMirror,
  nativeId?: string,
): CompileSpecOpts => {
  if (path === 'session' && turn.resume === undefined && nativeId !== undefined) {
    return compileForSpec(spec, { ...turn, resume: nativeId });
  }
  return compileForSpec(spec, turn);
};

const mapCompiled = (compiled: CompileSpecOpts, line: string, state: MapState): MapResult =>
  mapDemo(line, state, {
    format: compiled.format,
    structured: compiled.structured,
    canAsk: compiled.attention.canAsk,
    hasOnRequest: compiled.attention.hasOnRequest === true,
    onNoAnswer: compiled.attention.onNoAnswer === 'allow_once' ? 'allow_once' : 'reject',
    onRequestOutcome: 'approved',
  });

const baseOpts = {
  format: 'ndjson' as const,
  structured: true,
  canAsk: true,
  hasOnRequest: true,
  onNoAnswer: 'reject' as const,
  onRequestOutcome: 'approved' as const,
};

export const compileRulesHold = () => {
  if (scenario === 'text_blank') {
    const r = mapDemo('   ', { announced: false }, { ...baseOpts, format: 'text' });
    return r.events.length === 0;
  }
  if (scenario === 'text_line') {
    const r = mapDemo(' hello ', { announced: false }, { ...baseOpts, format: 'text' });
    return (
      r.events.length === 1 && r.events[0]?.['type'] === 'text.delta' && r.events[0]?.['text'] === ' hello '
    );
  }
  if (scenario === 'bad_json') {
    const r = mapDemo('{oops', { announced: false }, baseOpts);
    return r.events.length === 1 && r.events[0]?.['type'] === 'raw' && r.events[0]?.['payload'] === '{oops';
  }
  if (scenario === 'non_object') {
    const r = mapDemo('[1,2]', { announced: false }, baseOpts);
    return (
      r.events.length === 1 && r.events[0]?.['type'] === 'raw' && Array.isArray(r.events[0]?.['payload'])
    );
  }
  if (scenario === 'perm_unstructured') {
    const r = mapDemo(
      JSON.stringify({ type: 'permission_request' }),
      { announced: false },
      { ...baseOpts, structured: false },
    );
    return r.events.length === 1 && r.events[0]?.['type'] === 'raw' && r.replies.length === 0;
  }
  if (scenario === 'perm_cannot_ask') {
    const r = mapDemo(
      JSON.stringify({ type: 'permission_request' }),
      { announced: false },
      { ...baseOpts, canAsk: false },
    );
    return r.events.length === 1 && r.events[0]?.['type'] === 'raw' && r.replies.length === 0;
  }
  if (scenario === 'perm_no_handler') {
    const r = mapDemo(
      JSON.stringify({ type: 'permission_request' }),
      { announced: false },
      { ...baseOpts, hasOnRequest: false },
    );
    return r.events.length === 1 && r.events[0]?.['type'] === 'raw' && r.replies.length === 0;
  }
  if (scenario === 'perm_default_deny') {
    // Reaches settle only when structured+canAsk+hasOnRequest; fallback path is
    // exercised when hasOnRequest is ignored? In source settle requires all
    // three, so the no-handler branch stays raw (asserted above). This case
    // checks the fallback choice helper itself with structured routing disabled.
    const r = mapDemo(
      JSON.stringify({ type: 'control_request', ask_kind: 'native' }),
      { announced: false },
      {
        ...baseOpts,
        hasOnRequest: false,
        onNoAnswer: 'reject',
      },
    );
    const parsed = JSON.parse(r.replies[0] ?? '{}') as Record<string, unknown>;
    return r.events.length === 0 && parsed['outcome'] === 'rejected';
  }
  if (scenario === 'perm_default_allow') {
    const r = mapDemo(
      JSON.stringify({ type: 'control_request', ask_kind: 'native' }),
      { announced: false },
      {
        ...baseOpts,
        hasOnRequest: false,
        onNoAnswer: 'allow_once',
      },
    );
    const parsed = JSON.parse(r.replies[0] ?? '{}') as Record<string, unknown>;
    return r.events.length === 0 && parsed['outcome'] === 'approved';
  }
  if (scenario === 'perm_on_request') {
    const r = mapDemo(
      JSON.stringify({ type: 'permission_request', id: 'p1', title: 'Allow?' }),
      { announced: false },
      baseOpts,
    );
    const parsed = JSON.parse(r.replies[0] ?? '{}') as Record<string, unknown>;
    return (
      r.events.length === 0 &&
      parsed['type'] === 'permission_response' &&
      parsed['id'] === 'p1' &&
      parsed['outcome'] === 'approved'
    );
  }
  if (scenario === 'native_ask') {
    const r = mapDemo(
      JSON.stringify({ type: 'control_request', ask_kind: 'native' }),
      { announced: false },
      baseOpts,
    );
    const parsed = JSON.parse(r.replies[0] ?? '{}') as Record<string, unknown>;
    return r.events.length === 0 && parsed['type'] === 'control_response';
  }
  if (scenario === 'control_ack') {
    const r = mapDemo(JSON.stringify({ type: 'control_request', ack: true }), { announced: false }, baseOpts);
    return r.events.length === 0 && r.replies.length === 0;
  }
  if (scenario === 'drop_sideband') {
    const r = mapDemo(
      JSON.stringify({ type: 'drop', usageSide: { contextTokens: 42 }, quota: ['5h'], cmds: ['a'] }),
      { announced: false },
      baseOpts,
    );
    return (
      r.events.length === 3 &&
      r.events[0]?.['type'] === 'commands' &&
      r.events[1]?.['type'] === 'usage' &&
      r.events[1]?.['contextTokens'] === 42 &&
      r.events[2]?.['type'] === 'quota'
    );
  }
  if (scenario === 'first_init') {
    const state: MapState = { announced: false, cwd: '/w' };
    const r = mapDemo(JSON.stringify({ type: 'init', sessionId: 's1' }), state, baseOpts);
    return (
      state.announced &&
      state.sessionId === 's1' &&
      r.events.length === 1 &&
      r.events[0]?.['type'] === 'session.started' &&
      r.events[0]?.['sessionId'] === 's1' &&
      r.events[0]?.['cwd'] === '/w'
    );
  }
  if (scenario === 'second_init_sideband') {
    const state: MapState = { announced: false, cwd: '/w' };
    mapDemo(JSON.stringify({ type: 'init', sessionId: 's1' }), state, baseOpts);
    const r = mapDemo(
      JSON.stringify({ type: 'init', sessionId: 's2', usageSide: { contextTokens: 7 } }),
      state,
      baseOpts,
    );
    return (
      state.sessionId === 's1' &&
      r.events.length === 1 &&
      r.events[0]?.['type'] === 'usage' &&
      r.events[0]?.['contextTokens'] === 7
    );
  }
  if (scenario === 'init_fallback_resume') {
    const state: MapState = { announced: false, sessionId: 'resume-1', cwd: '/w' };
    const r = mapDemo(JSON.stringify({ type: 'init' }), state, baseOpts);
    return r.events[0]?.['sessionId'] === 'resume-1';
  }
  if (scenario === 'init_fallback_cwd') {
    const r = mapDemo(JSON.stringify({ type: 'init' }), { announced: false, cwd: '/w' }, baseOpts);
    return r.events[0]?.['sessionId'] === '/w';
  }
  if (scenario === 'init_fallback_unknown') {
    const r = mapDemo(JSON.stringify({ type: 'init' }), { announced: false }, baseOpts);
    return r.events[0]?.['sessionId'] === 'unknown';
  }
  if (scenario === 'nested_fields') {
    const r = mapDemo(
      JSON.stringify({ type: 'assistant', text: 'hi', inputTokens: 3, outputTokens: 2 }),
      { announced: false },
      baseOpts,
    );
    const event = r.events[0];
    const usage = isRecord(event?.['usage']) ? event['usage'] : undefined;
    return (
      event?.['type'] === 'text.delta' &&
      event?.['text'] === 'hi' &&
      usage?.['inputTokens'] === 3 &&
      usage?.['outputTokens'] === 2
    );
  }
  if (scenario === 'undefined_field_omitted') {
    const r = mapDemo(JSON.stringify({ type: 'assistant', inputTokens: 3 }), { announced: false }, baseOpts);
    const event = r.events[0];
    const usage = isRecord(event?.['usage']) ? event['usage'] : undefined;
    return (
      event?.['type'] === 'text.delta' &&
      event?.['text'] === undefined &&
      usage !== undefined &&
      usage['inputTokens'] === 3 &&
      usage['outputTokens'] === undefined
    );
  }
  if (scenario === 'invalid_event_type') {
    const r = mapDemo(
      JSON.stringify({ type: 'bad_event', usageSide: { contextTokens: 9 } }),
      { announced: false },
      baseOpts,
    );
    return (
      r.events.length === 2 &&
      r.events[0]?.['type'] === 'raw' &&
      r.events[1]?.['type'] === 'usage' &&
      r.events[1]?.['contextTokens'] === 9
    );
  }
  if (scenario === 'no_match_raw_sideband') {
    const r = mapDemo(JSON.stringify({ type: 'mystery', mcp: ['a', 'b'] }), { announced: false }, baseOpts);
    return (
      r.events.length === 2 &&
      r.events[0]?.['type'] === 'raw' &&
      r.events[1]?.['type'] === 'mcp.servers' &&
      r.events[1]?.['count'] === 2
    );
  }
  if (scenario === 'rule_order_first_wins') {
    const r = mapDemo(
      JSON.stringify({ type: 'permission_event', extra: 1 }),
      { announced: false },
      {
        ...baseOpts,
        structured: true,
      },
    );
    return r.events.length === 0 && r.replies.length === 0;
  }
  if (scenario === 'spec_format_default_ndjson') {
    const compiled = compileForSpec(
      {},
      { attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' } },
    );
    const r = mapCompiled(compiled, JSON.stringify({ type: 'assistant', text: 'hi' }), { announced: false });
    return (
      compiled.format === 'ndjson' &&
      compiled.structured === false &&
      r.events.length === 1 &&
      r.events[0]?.['type'] === 'text.delta' &&
      r.events[0]?.['text'] === 'hi'
    );
  }
  if (scenario === 'spec_format_text_framing') {
    const compiled = compileForSpec(
      { streamFormat: 'text' },
      { attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' } },
    );
    const r = mapCompiled(compiled, ' plain frame ', { announced: false });
    return (
      compiled.format === 'text' &&
      r.events.length === 1 &&
      r.events[0]?.['type'] === 'text.delta' &&
      r.events[0]?.['text'] === ' plain frame '
    );
  }
  if (scenario === 'spec_structured_from_attention') {
    const structured = compileForSpec(
      { attention: { structured: true } },
      {
        attention: {
          canAsk: true,
          interactive: true,
          onNoAnswer: 'deny',
          hasOnRequest: true,
        },
      },
    );
    const unstructured = compileForSpec(
      {},
      {
        attention: { canAsk: true, interactive: true, onNoAnswer: 'deny', hasOnRequest: true },
      },
    );
    const ask = JSON.stringify({ type: 'permission_request', id: 'p1', title: 'Run?' });
    const structuredResult = mapCompiled(structured, ask, { announced: false });
    const unstructuredResult = mapCompiled(unstructured, ask, { announced: false });
    return (
      structured.structured === true &&
      unstructured.structured === false &&
      structuredResult.events.length === 0 &&
      structuredResult.replies.length === 1 &&
      unstructuredResult.events.length === 1 &&
      unstructuredResult.events[0]?.['type'] === 'raw' &&
      unstructuredResult.replies.length === 0
    );
  }
  if (scenario === 'spec_sideband_forwarded') {
    const compiled = compileForSpec(
      { commands: true, mcp: true, usage: true, quota: true, control: true, tools: true },
      { attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' } },
    );
    return (
      compiled.commands === true &&
      compiled.mcp === true &&
      compiled.usage === true &&
      compiled.quota === true &&
      compiled.control === true &&
      compiled.tools === true
    );
  }
  if (scenario === 'spec_sideband_omitted') {
    const compiled = compileForSpec(
      {},
      { attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' } },
    );
    return (
      !('commands' in compiled) &&
      !('mcp' in compiled) &&
      !('usage' in compiled) &&
      !('quota' in compiled) &&
      !('control' in compiled) &&
      !('tools' in compiled)
    );
  }
  if (scenario === 'spec_turn_options_forwarded') {
    const attention = { canAsk: false, interactive: false, onNoAnswer: 'deny' as const };
    const forwarded = compileForSpec({}, { attention, cwd: '/workspace', resume: 'r1' });
    const omitted = compileForSpec({}, { attention });
    return (
      forwarded.attention.canAsk === false &&
      forwarded.attention.interactive === false &&
      forwarded.attention.onNoAnswer === 'deny' &&
      forwarded.cwd === '/workspace' &&
      forwarded.resume === 'r1' &&
      omitted.attention.canAsk === false &&
      omitted.attention.onNoAnswer === 'deny' &&
      !('cwd' in omitted) &&
      !('resume' in omitted)
    );
  }
  if (scenario === 'spec_session_format_text') {
    const attention = { canAsk: false, interactive: false, onNoAnswer: 'deny' as const };
    const compiled = compileForPath('session', { streamFormat: 'text' }, { attention }, 'native-1');
    const r = mapCompiled(compiled, 'session frame', { announced: false });
    return (
      compiled.format === 'text' &&
      compiled.resume === 'native-1' &&
      r.events.length === 1 &&
      r.events[0]?.['type'] === 'text.delta' &&
      r.events[0]?.['text'] === 'session frame'
    );
  }
  if (scenario === 'spec_paths_consistent') {
    const attention = { canAsk: false, interactive: false, onNoAnswer: 'deny' as const };
    const spec: SpecMirror = {
      streamFormat: 'text',
      attention: { structured: true },
      commands: true,
      mcp: true,
      usage: true,
      quota: true,
      control: true,
      tools: true,
    };
    const turn: TurnMirror = { attention, cwd: '/workspace', resume: 'r1' };
    const execOpts = compileForPath('exec', spec, turn);
    const replayOpts = compileForPath('replay', spec, turn);
    const sessionOpts = compileForPath('session', spec, turn, 'native-1');
    const sameWiring =
      execOpts.format === 'text' &&
      replayOpts.format === 'text' &&
      sessionOpts.format === 'text' &&
      execOpts.structured === true &&
      replayOpts.structured === true &&
      sessionOpts.structured === true &&
      execOpts.commands === true &&
      replayOpts.commands === true &&
      sessionOpts.commands === true &&
      execOpts.mcp === true &&
      replayOpts.mcp === true &&
      sessionOpts.mcp === true &&
      execOpts.usage === true &&
      replayOpts.usage === true &&
      sessionOpts.usage === true &&
      execOpts.quota === true &&
      replayOpts.quota === true &&
      sessionOpts.quota === true &&
      execOpts.control === true &&
      replayOpts.control === true &&
      sessionOpts.control === true &&
      execOpts.tools === true &&
      replayOpts.tools === true &&
      sessionOpts.tools === true &&
      execOpts.cwd === '/workspace' &&
      replayOpts.cwd === '/workspace' &&
      sessionOpts.cwd === '/workspace' &&
      execOpts.resume === 'r1' &&
      replayOpts.resume === 'r1' &&
      sessionOpts.resume === 'r1';
    const execResult = mapCompiled(execOpts, 'same wire', { announced: false });
    const replayResult = mapCompiled(replayOpts, 'same wire', { announced: false });
    const sessionResult = mapCompiled(sessionOpts, 'same wire', { announced: false });
    const sameTextFraming =
      execResult.events[0]?.['type'] === 'text.delta' &&
      execResult.events[0]?.['text'] === 'same wire' &&
      replayResult.events[0]?.['type'] === 'text.delta' &&
      replayResult.events[0]?.['text'] === 'same wire' &&
      sessionResult.events[0]?.['type'] === 'text.delta' &&
      sessionResult.events[0]?.['text'] === 'same wire';
    return sameWiring && sameTextFraming;
  }
  return true;
};
