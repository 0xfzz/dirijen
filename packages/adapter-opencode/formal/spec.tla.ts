/**
 * MODELED — mirrors `packages/adapter-opencode/src/opencode.ts`:
 *   - `parseOpencodeAuthList` (JSON array/object provider shapes, oauth mode,
 *     dedupe/order, label sanitisation);
 *   - `opencodeProbeAuth` / `OPENCODE_PROBE_AUTH` (args, timeout, check order,
 *     and XDG-data auth file declaration `path: 'opencode/auth.json'`,
 *     `xdg: 'data'`);
 *   - `opencodeModels.parse` (line filtering, ids with spaces, CRLF/trim);
 *   - the ordered exec-spec stream rules (`step_start` session announce once,
 *     `text`, completed-vs-other `tool_use`, narrow `step_finish` stop before
 *     broad usage, usage context sum, v2/v1 error message precedence, raw
 *     fallbacks) together with the compileRules state machine that announces a
 *     session only once per turn.
 * `opencode.ts` imports `node:path`/`@dirijen/exec`/`@dirijen/protocol`, whose
 * transitive Node built-ins TLA-ts cannot load, so the rules are replicated.
 *
 * State: `scenario` selects one auth/probe/models value branch; when it is
 * `stream_machine`, `streamAnnounced`/`streamSessionId`/`streamApplied` and
 * the last-line summary track repeated line mapping; `lineCase` selects the
 * current stream line preset.
 * Bounds: bounded literal enums; no numeric state beyond a small context-token
 * literal union; arrays in inputs are length ≤3.
 * No constraints or symmetry reductions.
 * Exclusions: process spawn/NDJSON transport, real filesystem auth files,
 * actual JSON encoding/decoding internals, exact CLI formatting, cwd/env
 * fallback values beyond the modeled session-id fallback.
 *
 * @covers packages/adapter-opencode/src/opencode.ts
 */
import { TLA } from 'tla-ts';

type Scenario =
  | 'stream_machine'
  | 'auth_empty'
  | 'auth_bad_json'
  | 'auth_scalar'
  | 'auth_null_json'
  | 'auth_empty_array'
  | 'auth_empty_object'
  | 'auth_array_strings_dedupe'
  | 'auth_array_objects_precedence'
  | 'auth_array_oauth'
  | 'auth_array_oauth_unnamed_sets_mode'
  | 'auth_array_filter_empty'
  | 'auth_object_map'
  | 'auth_object_oauth'
  | 'auth_more_than_three'
  | 'auth_token_label_omitted'
  | 'auth_ignores_exit_code'
  | 'auth_array_scalars_ignored'
  | 'auth_long_label_truncated'
  | 'probe_standalone'
  | 'probe_non_standalone'
  | 'probe_default_standalone'
  | 'probe_constant'
  | 'models_empty'
  | 'models_simple'
  | 'models_spaces_in_id'
  | 'models_crlf_and_blanks'
  | 'models_rejects_bad_lines'
  | 'models_multiple_slashes'
  | 'models_space_before_slash_accepted'
  | 'models_trims_surrounding';

type LineCase =
  | 'step_start_s1'
  | 'step_start_s2'
  | 'step_start_missing_id'
  | 'step_start_empty_id'
  | 'text_part'
  | 'text_missing_part'
  | 'text_with_session_id_field'
  | 'tool_completed_v2'
  | 'tool_completed_filediff'
  | 'tool_completed_filediff_no_output'
  | 'tool_completed_callid_fallback'
  | 'tool_failed'
  | 'tool_missing_status'
  | 'step_finish_stop_full'
  | 'step_finish_stop_no_tokens'
  | 'step_finish_stop_partial'
  | 'step_finish_tool_calls'
  | 'step_finish_other_reason'
  | 'error_v2'
  | 'error_v1'
  | 'error_missing'
  | 'unknown_type'
  | 'malformed_json'
  | 'non_object_json'
  | 'permission_request_raw';

type EventType =
  'none' | 'raw' | 'session.started' | 'text.delta' | 'tool.result' | 'turn.completed' | 'usage' | 'error';
type ToolOutcome = 'none' | 'ok' | 'failed';
type SessionOut = 'none' | 's1' | 's2' | 'unknown';
type ContextValue = -1 | 0 | 1 | 2 | 3 | 4 | 5 | 6;
type MessageSource = 'none' | 'v2' | 'v1' | 'missing';

let scenario: Scenario = 'auth_empty';
let streamAnnounced = false;
let streamSessionId: 'none' | 's1' | 's2' = 'none';
let streamApplied = false;
let lineCase: LineCase = 'text_part';
let lastPriorAnnounced = false;
let lastPriorSessionId: 'none' | 's1' | 's2' = 'none';
let lastEventType: EventType = 'none';
let lastToolStatus: ToolOutcome = 'none';
let lastSessionOut: SessionOut = 'none';
let lastContextTokens: ContextValue = -1;
let lastHasNestedUsage = false;
let lastMessageSource: MessageSource = 'none';
let lastRawIsString = false;

export const chooseScenario = (next: Scenario) => {
  scenario = next;
  if (next === 'stream_machine') return;
  // Value branches carry canonical stream state so they do not multiply the
  // stream-state-machine states.
  streamAnnounced = false;
  streamSessionId = 'none';
  streamApplied = false;
  lineCase = 'text_part';
  lastPriorAnnounced = false;
  lastPriorSessionId = 'none';
  lastEventType = 'none';
  lastToolStatus = 'none';
  lastSessionOut = 'none';
  lastContextTokens = -1;
  lastHasNestedUsage = false;
  lastMessageSource = 'none';
  lastRawIsString = false;
};

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const get = (root: unknown, ...path: Array<string | number>): unknown => {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof key === 'number') {
      if (!Array.isArray(cursor)) return undefined;
      cursor = cursor[key];
    } else {
      if (typeof cursor !== 'object' || Array.isArray(cursor)) return undefined;
      cursor = (cursor as Record<string, unknown>)[key];
    }
  }
  return cursor;
};

const sanitizeAuthLabel = (raw: string | undefined, maxLen = 80): string | undefined => {
  if (!raw) return undefined;
  const stripped = raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: mirrors harness-kit ANSI escape stripping
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return undefined;
  if (/^(?:sk-|rk-|pk-|ak-|AIza|ghp_|gho_|github_pat_|xox[baprs]-|ya29\.|Bearer\s+)/i.test(stripped)) {
    return undefined;
  }
  if (stripped.length >= 40 && !/[\s@.]/.test(stripped)) return undefined;
  return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 3)}...` : stripped;
};

interface AuthOut {
  state: string;
  mode?: string;
  provider?: string;
  reason?: string;
}

const parseOpencodeAuthList = (stdout: string, exitCode: number): AuthOut | null => {
  void exitCode;
  const raw = stdout.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  let providers: string[] = [];
  let hasOauth = false;
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (typeof entry === 'string') providers.push(entry);
      else if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const name = str(rec['provider']) ?? str(rec['id']) ?? str(rec['name']);
        if (name) providers.push(name);
        if (str(rec['type']) === 'oauth') hasOauth = true;
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    providers = Object.keys(rec);
    hasOauth = Object.values(rec).some(
      (value) =>
        Boolean(value) &&
        typeof value === 'object' &&
        str((value as Record<string, unknown>)['type']) === 'oauth',
    );
  }
  const deduped: string[] = [];
  for (const provider of providers) {
    if (provider && !deduped.includes(provider)) deduped.push(provider);
  }
  if (deduped.length === 0) {
    return { state: 'unauthenticated', reason: 'No OpenCode auth providers configured' };
  }
  const label = sanitizeAuthLabel(deduped.slice(0, 3).join(', '));
  return {
    state: 'authenticated',
    mode: hasOauth ? 'oauth-personal' : 'api-key',
    ...(label ? { provider: label } : {}),
  };
};

const probeAuth = (standalone = true): Record<string, unknown> => {
  const args = standalone
    ? ['auth', 'list', '--format', 'json', '--standalone']
    : ['auth', 'list', '--format', 'json'];
  return {
    kind: 'anyOf',
    checks: [
      { kind: 'command', args, timeoutMs: standalone ? 15000 : 5000, parse: 'parseOpencodeAuthList' },
      {
        kind: 'env',
        names: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'],
        mode: 'api-key',
      },
      {
        kind: 'file',
        path: 'opencode/auth.json',
        xdg: 'data',
        nonEmptyJson: true,
        mode: 'api-key',
      },
    ],
  };
};

const parseOpencodeModels = (stdout: string): Array<{ id: string }> => {
  const models: Array<{ id: string }> = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^[^\s/][^/]*\/\S/.test(line)) models.push({ id: line });
  }
  return models;
};

// --- mirrored exec-spec stream rules ----------------------------------------

interface StreamEvent {
  type: string;
  [key: string]: unknown;
}

interface MappingResult {
  events: StreamEvent[];
  announced: boolean;
  nextSessionId: 'none' | 's1' | 's2';
}

const stepContextTokens = (line: Record<string, unknown>): number | undefined => {
  const part = get(line, 'part');
  const input = num(get(part, 'tokens', 'input'));
  const read = num(get(part, 'tokens', 'cache', 'read'));
  const write = num(get(part, 'tokens', 'cache', 'write'));
  if (input === undefined && read === undefined && write === undefined) return undefined;
  return (input ?? 0) + (read ?? 0) + (write ?? 0);
};

const toolResultOf = (line: Record<string, unknown>): unknown => {
  const state = obj(get(line, 'part', 'state'));
  if (!state) return undefined;
  const output = state['output'] ?? state['error'];
  const meta = obj(state['metadata']);
  const filediff = meta ? obj(meta['filediff']) : undefined;
  if (filediff) {
    return {
      ...(output !== undefined ? { output } : {}),
      metadata: { filediff },
    };
  }
  return output;
};

const toolFields = (line: Record<string, unknown>): Record<string, unknown> => {
  const fields: Record<string, unknown> = {};
  const part = get(line, 'part');
  const id = str(get(part, 'id')) ?? str(get(part, 'callID'));
  const name = str(get(part, 'tool'));
  const input = get(part, 'state', 'input');
  const result = toolResultOf(line);
  const title = str(get(part, 'state', 'title')) ?? str(get(part, 'title'));
  if (id !== undefined) fields['id'] = id;
  if (name !== undefined) fields['name'] = name;
  if (input !== undefined) fields['input'] = input;
  if (result !== undefined) fields['result'] = result;
  if (title !== undefined) fields['title'] = title;
  return fields;
};

const nestedUsage = (line: Record<string, unknown>): Record<string, unknown> | undefined => {
  const part = get(line, 'part');
  const fields: Record<string, unknown> = {};
  const input = num(get(part, 'tokens', 'input'));
  const output = num(get(part, 'tokens', 'output'));
  const read = num(get(part, 'tokens', 'cache', 'read'));
  const write = num(get(part, 'tokens', 'cache', 'write'));
  const reasoning = num(get(part, 'tokens', 'reasoning'));
  const cost = num(get(part, 'cost'));
  const context = stepContextTokens(line);
  if (input !== undefined) fields['inputTokens'] = input;
  if (output !== undefined) fields['outputTokens'] = output;
  if (read !== undefined) fields['cachedInputTokens'] = read;
  if (write !== undefined) fields['cacheWriteTokens'] = write;
  if (reasoning !== undefined) fields['reasoningTokens'] = reasoning;
  if (cost !== undefined) fields['costUsd'] = cost;
  if (context !== undefined) fields['contextTokens'] = context;
  return Object.keys(fields).length > 0 ? fields : undefined;
};

const flatUsage = (line: Record<string, unknown>): StreamEvent => {
  const part = get(line, 'part');
  const fields: StreamEvent = { type: 'usage' };
  const input = num(get(part, 'tokens', 'input'));
  const output = num(get(part, 'tokens', 'output'));
  const read = num(get(part, 'tokens', 'cache', 'read'));
  const write = num(get(part, 'tokens', 'cache', 'write'));
  const reasoning = num(get(part, 'tokens', 'reasoning'));
  const cost = num(get(part, 'cost'));
  const context = stepContextTokens(line);
  if (input !== undefined) fields['inputTokens'] = input;
  if (output !== undefined) fields['outputTokens'] = output;
  if (read !== undefined) fields['cachedInputTokens'] = read;
  if (write !== undefined) fields['cacheWriteTokens'] = write;
  if (reasoning !== undefined) fields['reasoningTokens'] = reasoning;
  if (cost !== undefined) fields['costUsd'] = cost;
  if (context !== undefined) fields['contextTokens'] = context;
  return fields;
};

const classifyOpenCodePayload = (
  payload: Record<string, unknown>,
  priorAnnounced: boolean,
  priorSessionId: 'none' | 's1' | 's2',
): MappingResult => {
  if (payload['type'] === 'permission_request' || payload['type'] === 'attention_request') {
    return {
      events: [{ type: 'raw', transport: 'exec', payload }],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  if (payload['type'] === 'step_start') {
    if (priorAnnounced) {
      return { events: [], announced: true, nextSessionId: priorSessionId };
    }
    const explicit = str(payload['sessionID']);
    const emittedId = explicit ?? (priorSessionId === 'none' ? 'unknown' : priorSessionId);
    const nextSessionId: 'none' | 's1' | 's2' =
      explicit === 's1' ? 's1' : explicit === 's2' ? 's2' : priorSessionId;
    return {
      events: [{ type: 'session.started', sessionId: emittedId }],
      announced: true,
      nextSessionId,
    };
  }
  if (payload['type'] === 'text') {
    const text = str(get(payload, 'part', 'text'));
    return {
      events: [{ type: 'text.delta', ...(text !== undefined ? { text } : {}) }],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  if (payload['type'] === 'tool_use') {
    const status = get(payload, 'part', 'state', 'status');
    const fields = toolFields(payload);
    return {
      events: [
        {
          type: 'tool.result',
          ...fields,
          status: status === 'completed' ? 'ok' : 'failed',
        },
      ],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  if (payload['type'] === 'step_finish') {
    const reason = get(payload, 'part', 'reason');
    if (reason === 'stop') {
      const usage = nestedUsage(payload);
      return {
        events: [
          {
            type: 'turn.completed',
            stopReason: 'end_turn',
            ...(usage !== undefined ? { usage } : {}),
          },
        ],
        announced: priorAnnounced,
        nextSessionId: priorSessionId,
      };
    }
    return {
      events: [flatUsage(payload)],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  if (payload['type'] === 'error') {
    const message = str(get(payload, 'error', 'message')) ?? str(get(payload, 'error', 'data', 'message'));
    return {
      events: [{ type: 'error', ...(message !== undefined ? { message } : {}) }],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  return {
    events: [{ type: 'raw', transport: 'exec', payload }],
    announced: priorAnnounced,
    nextSessionId: priorSessionId,
  };
};

const linePayload = (next: LineCase): Record<string, unknown> | string => {
  if (next === 'malformed_json') return 'not json';
  if (next === 'non_object_json') return [1, 2] as unknown as Record<string, unknown>;
  if (next === 'step_start_s1') return { type: 'step_start', sessionID: 's1' };
  if (next === 'step_start_s2') return { type: 'step_start', sessionID: 's2' };
  if (next === 'step_start_missing_id') return { type: 'step_start' };
  if (next === 'step_start_empty_id') return { type: 'step_start', sessionID: '' };
  if (next === 'text_part') return { type: 'text', part: { text: 'hello' } };
  if (next === 'text_missing_part') return { type: 'text' };
  if (next === 'text_with_session_id_field') {
    return { type: 'text', sessionID: 's1', part: { text: 'hi' } };
  }
  if (next === 'tool_completed_v2') {
    return {
      type: 'tool_use',
      part: {
        id: 'call1',
        tool: 'read',
        state: {
          status: 'completed',
          input: { path: 'a.txt' },
          output: 'hello',
          title: 'read a.txt',
        },
      },
    };
  }
  if (next === 'tool_completed_filediff') {
    return {
      type: 'tool_use',
      part: {
        id: 'call2',
        tool: 'edit',
        state: {
          status: 'completed',
          output: 'patched',
          metadata: { filediff: { path: 'a.txt', added: 1, deleted: 0 } },
        },
      },
    };
  }
  if (next === 'tool_completed_filediff_no_output') {
    return {
      type: 'tool_use',
      part: {
        id: 'call3',
        tool: 'edit',
        state: {
          status: 'completed',
          metadata: { filediff: { path: 'a.txt', added: 1 } },
        },
      },
    };
  }
  if (next === 'tool_completed_callid_fallback') {
    return {
      type: 'tool_use',
      part: {
        callID: 'call4',
        tool: 'bash',
        title: 'Bash: ls',
        state: { status: 'completed', input: { command: 'ls' }, output: 'a.txt' },
      },
    };
  }
  if (next === 'tool_failed') {
    return {
      type: 'tool_use',
      part: {
        id: 'call5',
        tool: 'bash',
        state: { status: 'failed', input: { command: 'false' }, error: 'exit 1' },
      },
    };
  }
  if (next === 'tool_missing_status') {
    return { type: 'tool_use', part: { id: 'call6', tool: 'read', state: {} } };
  }
  if (next === 'step_finish_stop_full') {
    return {
      type: 'step_finish',
      part: {
        reason: 'stop',
        tokens: { input: 1, output: 2, cache: { read: 3, write: 1 }, reasoning: 1 },
        cost: 0,
      },
    };
  }
  if (next === 'step_finish_stop_no_tokens') {
    return { type: 'step_finish', part: { reason: 'stop' } };
  }
  if (next === 'step_finish_stop_partial') {
    return {
      type: 'step_finish',
      part: { reason: 'stop', tokens: { cache: { read: 3 } } },
    };
  }
  if (next === 'step_finish_tool_calls') {
    return {
      type: 'step_finish',
      part: {
        reason: 'tool-calls',
        tokens: { input: 1, output: 2, cache: { read: 3, write: 1 } },
      },
    };
  }
  if (next === 'step_finish_other_reason') {
    return {
      type: 'step_finish',
      part: { reason: 'length', tokens: { output: 2 } },
    };
  }
  if (next === 'error_v2') {
    return { type: 'error', error: { message: 'Free limit reached' } };
  }
  if (next === 'error_v1') {
    return { type: 'error', error: { data: { message: 'older error' } } };
  }
  if (next === 'error_missing') return { type: 'error', error: {} };
  if (next === 'unknown_type') return { type: 'mystery' };
  return { type: 'permission_request', id: 'p1' };
};

const applyLineMirror = (
  next: LineCase,
  priorAnnounced: boolean,
  priorSessionId: 'none' | 's1' | 's2',
): MappingResult => {
  const payload = linePayload(next);
  if (next === 'malformed_json') {
    return {
      events: [{ type: 'raw', transport: 'exec', payload }],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  if (next === 'non_object_json') {
    return {
      events: [{ type: 'raw', transport: 'exec', payload }],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  if (typeof payload === 'string') {
    return {
      events: [{ type: 'raw', transport: 'exec', payload }],
      announced: priorAnnounced,
      nextSessionId: priorSessionId,
    };
  }
  return classifyOpenCodePayload(payload, priorAnnounced, priorSessionId);
};

// --- stream state machine ----------------------------------------------------

export const applyLine = (next: LineCase) => {
  if (scenario !== 'stream_machine') return;
  const priorAnnounced = streamAnnounced;
  const priorSessionId = streamSessionId;
  const result = applyLineMirror(next, priorAnnounced, priorSessionId);
  lineCase = next;
  streamApplied = true;
  lastPriorAnnounced = priorAnnounced;
  lastPriorSessionId = priorSessionId;
  streamAnnounced = result.announced;
  streamSessionId = result.nextSessionId;

  const event = result.events[0];
  lastEventType = event === undefined ? 'none' : (event.type as EventType);
  lastToolStatus = event?.type === 'tool.result' ? (event['status'] === 'ok' ? 'ok' : 'failed') : 'none';
  lastSessionOut =
    event?.type === 'session.started'
      ? event['sessionId'] === 's1'
        ? 's1'
        : event['sessionId'] === 's2'
          ? 's2'
          : 'unknown'
      : 'none';
  const usageObj = obj(event?.['usage']);
  lastHasNestedUsage = usageObj !== undefined;
  const context = event?.['contextTokens'] ?? usageObj?.['contextTokens'];
  const contextNum = typeof context === 'number' ? context : -1;
  lastContextTokens =
    contextNum === 0 ||
    contextNum === 1 ||
    contextNum === 2 ||
    contextNum === 3 ||
    contextNum === 4 ||
    contextNum === 5 ||
    contextNum === 6
      ? contextNum
      : -1;
  lastMessageSource =
    event?.type === 'error'
      ? typeof event['message'] === 'string'
        ? event['message'] === 'Free limit reached'
          ? 'v2'
          : event['message'] === 'older error'
            ? 'v1'
            : 'missing'
        : 'missing'
      : 'none';
  lastRawIsString = typeof event?.['payload'] === 'string';
};

// --- invariants --------------------------------------------------------------

export const authListRulesHold = () => {
  if (scenario === 'auth_empty') {
    return parseOpencodeAuthList('', 0) === null;
  }
  if (scenario === 'auth_bad_json') return parseOpencodeAuthList('not json', 0) === null;
  if (scenario === 'auth_scalar') {
    const r = parseOpencodeAuthList('42', 0);
    return r?.state === 'unauthenticated' && r.reason === 'No OpenCode auth providers configured';
  }
  if (scenario === 'auth_null_json') {
    return parseOpencodeAuthList('null', 0)?.state === 'unauthenticated';
  }
  if (scenario === 'auth_empty_array') {
    return parseOpencodeAuthList('[]', 0)?.state === 'unauthenticated';
  }
  if (scenario === 'auth_empty_object') {
    return parseOpencodeAuthList('{}', 0)?.state === 'unauthenticated';
  }
  if (scenario === 'auth_array_strings_dedupe') {
    const r = parseOpencodeAuthList(JSON.stringify(['openai', 'anthropic', 'openai']), 0);
    return r?.state === 'authenticated' && r.mode === 'api-key' && r.provider === 'openai, anthropic';
  }
  if (scenario === 'auth_array_objects_precedence') {
    const r = parseOpencodeAuthList(
      JSON.stringify([
        { provider: 'p', id: 'i', name: 'n' },
        { id: 'i2', name: 'n2' },
        { name: 'n3', type: 'api-key' },
      ]),
      0,
    );
    return r?.state === 'authenticated' && r.mode === 'api-key' && r.provider === 'p, i2, n3';
  }
  if (scenario === 'auth_array_oauth') {
    const r = parseOpencodeAuthList(JSON.stringify([{ provider: 'openai', type: 'oauth' }, 'openai']), 0);
    return r?.state === 'authenticated' && r.mode === 'oauth-personal' && r.provider === 'openai';
  }
  if (scenario === 'auth_array_oauth_unnamed_sets_mode') {
    const r = parseOpencodeAuthList(JSON.stringify([{ provider: 'p' }, { type: 'oauth' }]), 0);
    return r?.state === 'authenticated' && r.mode === 'oauth-personal' && r.provider === 'p';
  }
  if (scenario === 'auth_array_filter_empty') {
    const r = parseOpencodeAuthList(JSON.stringify(['', { provider: '' }, { id: '' }, 'ok', 'ok']), 0);
    return r?.state === 'authenticated' && r.provider === 'ok';
  }
  if (scenario === 'auth_object_map') {
    const r = parseOpencodeAuthList(
      JSON.stringify({ openai: { type: 'api-key' }, anthropic: { type: 'api-key' } }),
      0,
    );
    return r?.state === 'authenticated' && r.mode === 'api-key' && r.provider === 'openai, anthropic';
  }
  if (scenario === 'auth_object_oauth') {
    const r = parseOpencodeAuthList(
      JSON.stringify({ openai: { type: 'oauth' }, anthropic: { type: 'api-key' } }),
      0,
    );
    return r?.state === 'authenticated' && r.mode === 'oauth-personal';
  }
  if (scenario === 'auth_more_than_three') {
    const r = parseOpencodeAuthList(JSON.stringify({ a: {}, b: {}, c: {}, d: {} }), 0);
    return r?.state === 'authenticated' && r.provider === 'a, b, c';
  }
  if (scenario === 'auth_token_label_omitted') {
    const r = parseOpencodeAuthList(JSON.stringify(['sk-secret-token']), 0);
    return r?.state === 'authenticated' && r.mode === 'api-key' && r.provider === undefined;
  }
  if (scenario === 'auth_ignores_exit_code') {
    const a = parseOpencodeAuthList(JSON.stringify(['openai']), 0);
    const b = parseOpencodeAuthList(JSON.stringify(['openai']), 17);
    return a?.state === 'authenticated' && b?.state === 'authenticated' && a.provider === b.provider;
  }
  if (scenario === 'auth_array_scalars_ignored') {
    const r = parseOpencodeAuthList(JSON.stringify([1, null, true, 'p']), 0);
    return r?.state === 'authenticated' && r.provider === 'p';
  }
  if (scenario === 'auth_long_label_truncated') {
    const long = 'word '.repeat(20);
    const r = parseOpencodeAuthList(JSON.stringify([long]), 0);
    return (
      r?.state === 'authenticated' &&
      typeof r.provider === 'string' &&
      r.provider.length === 80 &&
      r.provider.endsWith('...')
    );
  }
  return true;
};

export const probeRulesHold = () => {
  if (scenario === 'probe_standalone') {
    const spec = probeAuth(true);
    const checks = spec['checks'];
    const command = Array.isArray(checks) ? obj(checks[0]) : undefined;
    const args = command?.['args'];
    return (
      spec['kind'] === 'anyOf' &&
      Array.isArray(checks) &&
      checks.length === 3 &&
      command?.['kind'] === 'command' &&
      Array.isArray(args) &&
      args.length === 5 &&
      args[4] === '--standalone' &&
      command?.['timeoutMs'] === 15000 &&
      obj(checks[1])?.['kind'] === 'env' &&
      obj(checks[1])?.['mode'] === 'api-key' &&
      obj(checks[2])?.['kind'] === 'file' &&
      obj(checks[2])?.['path'] === 'opencode/auth.json' &&
      obj(checks[2])?.['xdg'] === 'data' &&
      !('configDirEnv' in (obj(checks[2]) ?? {})) &&
      obj(checks[2])?.['nonEmptyJson'] === true
    );
  }
  if (scenario === 'probe_non_standalone') {
    const spec = probeAuth(false);
    const checks = spec['checks'];
    const command = Array.isArray(checks) ? obj(checks[0]) : undefined;
    const args = command?.['args'];
    return Array.isArray(args) && args.length === 4 && args[3] === 'json' && command?.['timeoutMs'] === 5000;
  }
  if (scenario === 'probe_default_standalone') {
    const a = probeAuth();
    const b = probeAuth(true);
    const ac = obj(Array.isArray(a['checks']) ? a['checks'][0] : undefined);
    const bc = obj(Array.isArray(b['checks']) ? b['checks'][0] : undefined);
    const aa = ac?.['args'];
    const ba = bc?.['args'];
    return (
      a['kind'] === b['kind'] &&
      ac?.['timeoutMs'] === bc?.['timeoutMs'] &&
      Array.isArray(aa) &&
      Array.isArray(ba) &&
      aa.length === ba.length &&
      aa[0] === ba[0] &&
      aa[4] === ba[4]
    );
  }
  if (scenario === 'probe_constant') {
    const spec = probeAuth(true);
    const checks = spec['checks'];
    const env = Array.isArray(checks) ? obj(checks[1]) : undefined;
    const names = env?.['names'];
    return (
      Array.isArray(names) &&
      names.length === 4 &&
      names[0] === 'OPENAI_API_KEY' &&
      names[3] === 'OPENROUTER_API_KEY'
    );
  }
  return true;
};

export const modelsParserRulesHold = () => {
  if (scenario === 'models_empty') return parseOpencodeModels('').length === 0;
  if (scenario === 'models_simple') {
    const list = parseOpencodeModels('provider/model');
    return list.length === 1 && list[0]?.id === 'provider/model';
  }
  if (scenario === 'models_spaces_in_id') {
    const list = parseOpencodeModels('omniroute/aihorde/AAM XL');
    return list.length === 1 && list[0]?.id === 'omniroute/aihorde/AAM XL';
  }
  if (scenario === 'models_crlf_and_blanks') {
    const list = parseOpencodeModels('p1/m1\r\n\r\n  p2/m2  \n');
    return list.length === 2 && list[0]?.id === 'p1/m1' && list[1]?.id === 'p2/m2';
  }
  if (scenario === 'models_rejects_bad_lines') {
    const list = parseOpencodeModels(['/leading', 'noslash', 'provider/', 'a/   ', '/'].join('\n'));
    return list.length === 0;
  }
  if (scenario === 'models_multiple_slashes') {
    const list = parseOpencodeModels('a/b/c');
    return list.length === 1 && list[0]?.id === 'a/b/c';
  }
  if (scenario === 'models_space_before_slash_accepted') {
    const list = parseOpencodeModels('a b/c');
    return list.length === 1 && list[0]?.id === 'a b/c';
  }
  if (scenario === 'models_trims_surrounding') {
    const list = parseOpencodeModels('   p/m   ');
    return list.length === 1 && list[0]?.id === 'p/m';
  }
  return true;
};

export const streamRulesHold = () => {
  if (scenario !== 'stream_machine') {
    return (
      lineCase === 'text_part' &&
      !streamApplied &&
      !streamAnnounced &&
      streamSessionId === 'none' &&
      lastEventType === 'none'
    );
  }
  if (!streamApplied) return true;

  if (lineCase === 'step_start_s1') {
    if (lastPriorAnnounced) {
      return lastEventType === 'none' && lastSessionOut === 'none' && streamAnnounced;
    }
    return (
      lastEventType === 'session.started' &&
      lastSessionOut === 's1' &&
      streamSessionId === 's1' &&
      streamAnnounced
    );
  }
  if (lineCase === 'step_start_s2') {
    if (lastPriorAnnounced) {
      return lastEventType === 'none' && lastSessionOut === 'none' && streamAnnounced;
    }
    return (
      lastEventType === 'session.started' &&
      lastSessionOut === 's2' &&
      streamSessionId === 's2' &&
      streamAnnounced
    );
  }
  if (lineCase === 'step_start_missing_id' || lineCase === 'step_start_empty_id') {
    if (lastPriorAnnounced) return lastEventType === 'none';
    return (
      lastEventType === 'session.started' &&
      lastSessionOut === 'unknown' &&
      streamAnnounced &&
      streamSessionId === 'none'
    );
  }
  if (lineCase === 'text_part') {
    return lastEventType === 'text.delta' && lastContextTokens === -1;
  }
  if (lineCase === 'text_missing_part') {
    return lastEventType === 'text.delta' && lastContextTokens === -1;
  }
  if (lineCase === 'text_with_session_id_field') {
    return lastEventType === 'text.delta' && lastSessionOut === 'none';
  }
  if (lineCase === 'tool_completed_v2' || lineCase === 'tool_completed_callid_fallback') {
    return lastEventType === 'tool.result' && lastToolStatus === 'ok';
  }
  if (lineCase === 'tool_completed_filediff' || lineCase === 'tool_completed_filediff_no_output') {
    return lastEventType === 'tool.result' && lastToolStatus === 'ok';
  }
  if (lineCase === 'tool_failed' || lineCase === 'tool_missing_status') {
    return lastEventType === 'tool.result' && lastToolStatus === 'failed';
  }
  if (lineCase === 'step_finish_stop_full') {
    // Stop narrow rule wins: turn.completed carries nested usage, no separate usage.
    return lastEventType === 'turn.completed' && lastHasNestedUsage && lastContextTokens === 5;
  }
  if (lineCase === 'step_finish_stop_no_tokens') {
    return lastEventType === 'turn.completed' && !lastHasNestedUsage && lastContextTokens === -1;
  }
  if (lineCase === 'step_finish_stop_partial') {
    return lastEventType === 'turn.completed' && lastHasNestedUsage && lastContextTokens === 3;
  }
  if (lineCase === 'step_finish_tool_calls') {
    return lastEventType === 'usage' && !lastHasNestedUsage && lastContextTokens === 5;
  }
  if (lineCase === 'step_finish_other_reason') {
    return lastEventType === 'usage' && lastContextTokens === -1;
  }
  if (lineCase === 'error_v2') {
    return lastEventType === 'error' && lastMessageSource === 'v2';
  }
  if (lineCase === 'error_v1') {
    return lastEventType === 'error' && lastMessageSource === 'v1';
  }
  if (lineCase === 'error_missing') {
    return lastEventType === 'error' && lastMessageSource === 'missing';
  }
  if (lineCase === 'unknown_type' || lineCase === 'permission_request_raw') {
    return lastEventType === 'raw' && !lastRawIsString;
  }
  if (lineCase === 'malformed_json') {
    return lastEventType === 'raw' && lastRawIsString;
  }
  return lastEventType === 'raw' && !lastRawIsString;
};

export const streamLineDetailsHold = () => {
  if (scenario !== 'stream_machine' || !streamApplied) return true;
  const result = applyLineMirror(lineCase, lastPriorAnnounced, lastPriorSessionId);
  if (lineCase === 'step_start_s1' || lineCase === 'step_start_s2') {
    if (lastPriorAnnounced) return result.events.length === 0;
    const ev = result.events[0];
    return ev?.type === 'session.started' && ev['sessionId'] === (lineCase === 'step_start_s1' ? 's1' : 's2');
  }
  if (lineCase === 'step_start_missing_id' || lineCase === 'step_start_empty_id') {
    if (lastPriorAnnounced) return result.events.length === 0;
    return result.events[0]?.['sessionId'] === 'unknown';
  }
  const ev = result.events[0];
  if (lineCase === 'text_part') return ev?.['type'] === 'text.delta' && ev['text'] === 'hello';
  if (lineCase === 'text_missing_part') {
    return ev?.['type'] === 'text.delta' && !('text' in (ev ?? {}));
  }
  if (lineCase === 'text_with_session_id_field') {
    return ev?.['type'] === 'text.delta' && ev['text'] === 'hi';
  }
  if (lineCase === 'tool_completed_v2') {
    const input = obj(ev?.['input']);
    return (
      ev?.['type'] === 'tool.result' &&
      ev['id'] === 'call1' &&
      ev['name'] === 'read' &&
      ev['status'] === 'ok' &&
      input?.['path'] === 'a.txt' &&
      ev['result'] === 'hello' &&
      ev['title'] === 'read a.txt'
    );
  }
  if (lineCase === 'tool_completed_filediff') {
    const out = obj(ev?.['result']);
    const meta = obj(out?.['metadata']);
    const diff = obj(meta?.['filediff']);
    return out?.['output'] === 'patched' && diff?.['path'] === 'a.txt';
  }
  if (lineCase === 'tool_completed_filediff_no_output') {
    const out = obj(ev?.['result']);
    const meta = obj(out?.['metadata']);
    return out !== undefined && !('output' in out) && obj(meta?.['filediff']) !== undefined;
  }
  if (lineCase === 'tool_completed_callid_fallback') {
    return (
      ev?.['id'] === 'call4' &&
      ev['title'] === 'Bash: ls' &&
      ev['result'] === 'a.txt' &&
      ev['status'] === 'ok'
    );
  }
  if (lineCase === 'tool_failed') {
    return ev?.['status'] === 'failed' && ev['result'] === 'exit 1' && ev['id'] === 'call5';
  }
  if (lineCase === 'tool_missing_status') {
    return ev?.['status'] === 'failed' && !('result' in (ev ?? {}));
  }
  if (lineCase === 'step_finish_stop_full') {
    const usage = obj(ev?.['usage']);
    return (
      ev?.['type'] === 'turn.completed' &&
      ev['stopReason'] === 'end_turn' &&
      usage?.['inputTokens'] === 1 &&
      usage?.['outputTokens'] === 2 &&
      usage?.['cachedInputTokens'] === 3 &&
      usage?.['cacheWriteTokens'] === 1 &&
      usage?.['reasoningTokens'] === 1 &&
      usage?.['costUsd'] === 0 &&
      usage?.['contextTokens'] === 5
    );
  }
  if (lineCase === 'step_finish_stop_no_tokens') {
    return ev?.['type'] === 'turn.completed' && ev['stopReason'] === 'end_turn' && !('usage' in (ev ?? {}));
  }
  if (lineCase === 'step_finish_stop_partial') {
    const usage = obj(ev?.['usage']);
    return (
      ev?.['type'] === 'turn.completed' &&
      usage?.['cachedInputTokens'] === 3 &&
      usage?.['contextTokens'] === 3 &&
      !('inputTokens' in (usage ?? {}))
    );
  }
  if (lineCase === 'step_finish_tool_calls') {
    return (
      ev?.['type'] === 'usage' &&
      ev['inputTokens'] === 1 &&
      ev['outputTokens'] === 2 &&
      ev['cachedInputTokens'] === 3 &&
      ev['cacheWriteTokens'] === 1 &&
      ev['contextTokens'] === 5 &&
      !('stopReason' in (ev ?? {}))
    );
  }
  if (lineCase === 'step_finish_other_reason') {
    return ev?.['type'] === 'usage' && ev['outputTokens'] === 2 && !('contextTokens' in (ev ?? {}));
  }
  if (lineCase === 'error_v2') return ev?.['type'] === 'error' && ev['message'] === 'Free limit reached';
  if (lineCase === 'error_v1') return ev?.['type'] === 'error' && ev['message'] === 'older error';
  if (lineCase === 'error_missing') {
    return ev?.['type'] === 'error' && !('message' in (ev ?? {}));
  }
  if (lineCase === 'malformed_json') {
    return ev?.['type'] === 'raw' && ev['payload'] === 'not json';
  }
  if (lineCase === 'non_object_json') {
    return ev?.['type'] === 'raw' && Array.isArray(ev['payload']);
  }
  return ev?.['type'] === 'raw' && obj(ev['payload']) !== undefined;
};

/** Explicit transition invariant for the once-per-turn session announcement. */
export const announcedSessionNeverReverts = TLA.always(
  (before: { scenario: Scenario; streamAnnounced: boolean }) =>
    before.scenario !== 'stream_machine' ||
    scenario !== 'stream_machine' ||
    !before.streamAnnounced ||
    streamAnnounced,
);
