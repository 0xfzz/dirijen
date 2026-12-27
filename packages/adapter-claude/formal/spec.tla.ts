/**
 * MODELED — mirrors the remaining Claude rules whose module pulls
 * `node:path`/`@dirijen/exec`/`@dirijen/platform` (unsupported by TLA-ts):
 *   - `packages/adapter-claude/src/claude.ts`: `parseClaudeAuthStatus`, quota
 *     windows from `rate_limit_event`, prompt/context token accounting,
 *     `usage` side-band gating, slash-command extraction, and the ordered
 *     stream mapping rules (narrow `turn.completed` before broad `error`,
 *     rejected/ok tool results, empty-thinking drop);
 *   - `packages/adapter-claude/src/index.ts`: `claudeSpecFor` argv/probe/login
 *     rewriting and `createAdapter` config-dir env folding.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: process spawn/NDJSON transport, filesystem fetches, command
 * discovery, exact CLI error text, network quota endpoint.
 *
 * @covers packages/adapter-claude/src/claude.ts packages/adapter-claude/src/index.ts
 */
type Scenario =
  | 'auth_empty'
  | 'auth_bad_json'
  | 'auth_logged_out'
  | 'auth_api_key'
  | 'auth_oauth'
  | 'auth_unknown'
  | 'quota_unified'
  | 'quota_empty_entry'
  | 'quota_fallback'
  | 'quota_empty'
  | 'quota_unknown_label'
  | 'tokens_sum'
  | 'tokens_partial'
  | 'tokens_absent'
  | 'tokens_last_iteration'
  | 'context_window_max_tokens'
  | 'context_window_per_turn'
  | 'context_window_1m_suffix'
  | 'usage_assistant'
  | 'usage_assistant_1m'
  | 'usage_child_skipped'
  | 'usage_result_window'
  | 'commands_filter'
  | 'rules_session_started'
  | 'rules_text'
  | 'rules_empty_thinking_drop'
  | 'rules_thinking'
  | 'rules_tool_call'
  | 'rules_tool_result_failed'
  | 'rules_tool_result_ok'
  | 'rules_result_success'
  | 'rules_result_error'
  | 'launch_default'
  | 'launch_custom_binary'
  | 'launch_extra_args'
  | 'env_config_dir'
  | 'env_blank_config_dir';

let scenario: Scenario = 'rules_result_success';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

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

// --- claude.ts auth status ---------------------------------------------------

const parseAuth = (
  stdout: string,
): { state: string; mode?: string; account?: string; provider?: string } | null => {
  const raw = stdout.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const rec = obj(parsed);
  if (!rec) return null;
  if (rec['loggedIn'] === true) {
    const authMethod = str(rec['authMethod'])?.toLowerCase();
    const apiProvider = str(rec['apiProvider']);
    const mode = authMethod?.includes('api') || authMethod === 'api_key' ? 'api-key' : 'oauth-personal';
    const account = str(rec['email']) ?? str(rec['orgName']);
    const provider = apiProvider ?? authMethod;
    return {
      state: 'authenticated',
      mode,
      ...(account ? { account } : {}),
      ...(provider ? { provider } : {}),
    };
  }
  if (rec['loggedIn'] === false) return { state: 'unauthenticated' };
  return null;
};

// --- claude.ts quota windows -------------------------------------------------

const WINDOW_SECONDS: Record<string, number> = {
  session: 18000,
  weekly_all: 604800,
  five_hour: 18000,
  seven_day: 604800,
};

const epochMs = (value: unknown): number | undefined => {
  const seconds = num(value);
  return seconds === undefined || seconds <= 0 ? undefined : seconds > 1e11 ? seconds : seconds * 1000;
};

const quotaStatusForPercent = (used: number | undefined): string =>
  used === undefined || used < 90 ? 'allowed' : used >= 100 ? 'rejected' : 'warning';

interface QuotaOut {
  status: string;
  limitType?: string;
  windowSeconds?: number;
  usedPercent?: number;
  resetsAt?: number;
}

const quotaWindows = (line: Record<string, unknown>): QuotaOut[] | undefined => {
  if (line['type'] !== 'rate_limit_event') return undefined;
  const info = obj(line['rate_limit_info']);
  if (!info) return undefined;
  const windows: QuotaOut[] = [];
  const unified = obj(info['unifiedWindows']);
  if (unified) {
    for (const label of Object.keys(unified)) {
      const entry = obj(unified[label]);
      if (!entry) continue;
      const utilization = num(entry['utilization']);
      const used =
        utilization === undefined ? undefined : Math.round(Math.min(100, Math.max(0, utilization * 100)));
      const resetsAt = epochMs(entry['resetsAt']);
      const rawStatus = entry['status'];
      const status =
        rawStatus === 'allowed' || rawStatus === 'warning' || rawStatus === 'rejected'
          ? rawStatus
          : undefined;
      if (used === undefined && resetsAt === undefined && status === undefined) continue;
      const seconds = Object.hasOwn(WINDOW_SECONDS, label) ? WINDOW_SECONDS[label] : undefined;
      windows.push({
        status: status ?? quotaStatusForPercent(used),
        limitType: label,
        ...(seconds !== undefined ? { windowSeconds: seconds } : {}),
        ...(used !== undefined ? { usedPercent: used } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      });
    }
  }
  if (windows.length > 0) return windows;
  const label = str(info['rateLimitType']) ?? str(info['quotaType']);
  const resetsAt = epochMs(info['resetsAt']);
  const rawStatus = info['status'];
  const status =
    rawStatus === 'allowed' || rawStatus === 'warning' || rawStatus === 'rejected' ? rawStatus : undefined;
  if (label === undefined && resetsAt === undefined && status === undefined) return undefined;
  const seconds =
    label !== undefined && Object.hasOwn(WINDOW_SECONDS, label) ? WINDOW_SECONDS[label] : undefined;
  return [
    {
      status: status ?? 'allowed',
      ...(label !== undefined ? { limitType: label } : {}),
      ...(seconds !== undefined ? { windowSeconds: seconds } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    },
  ];
};

// --- claude.ts tokens / usage ------------------------------------------------

const promptTokensFrom = (usage: Record<string, unknown> | undefined): number | undefined => {
  if (usage === undefined) return undefined;
  const parts = [
    num(usage['input_tokens']),
    num(usage['cache_creation_input_tokens']),
    num(usage['cache_read_input_tokens']),
  ];
  if (parts.every((part) => part === undefined)) return undefined;
  return parts.reduce<number>((total, part) => total + (part ?? 0), 0);
};

const promptTokensOf = (line: Record<string, unknown>): number | undefined => {
  const usage = obj(get(line, 'usage'));
  if (usage === undefined) return undefined;
  const iterations = usage['iterations'];
  const last = Array.isArray(iterations) ? obj(iterations[iterations.length - 1]) : undefined;
  return promptTokensFrom(last) ?? promptTokensFrom(usage);
};

const ONE_MILLION_WINDOW = 1_000_000;
const windowFromModelId = (modelId: string): number | undefined =>
  modelId.includes('[1m]') ? ONE_MILLION_WINDOW : undefined;

const contextWindowOf = (line: Record<string, unknown>): number | undefined => {
  const perTurn = obj(get(line, 'model_usage_since_last_result'));
  const cumulative = obj(get(line, 'modelUsage'));
  const usage = perTurn !== undefined && Object.keys(perTurn).length > 0 ? perTurn : cumulative;
  if (usage === undefined) return undefined;
  let best: { tokens: number; window: number | undefined } | undefined;
  for (const [modelId, entry] of Object.entries(usage)) {
    const record = obj(entry);
    if (record === undefined) continue;
    const tokens =
      (num(record['inputTokens']) ?? 0) +
      (num(record['cacheCreationInputTokens']) ?? 0) +
      (num(record['cacheReadInputTokens']) ?? 0);
    if (best === undefined || tokens > best.tokens) {
      const reported = num(record['contextWindow']);
      best = {
        tokens,
        window: reported !== undefined && reported > 0 ? reported : windowFromModelId(modelId),
      };
    }
  }
  return best?.window;
};

const usageSideband = (line: Record<string, unknown>): Record<string, unknown> | undefined => {
  if (line['type'] === 'assistant') {
    if (str(line['parent_tool_use_id']) !== undefined) return undefined;
    const messageUsage = obj(get(line, 'message', 'usage'));
    const tokens = promptTokensFrom(messageUsage);
    if (tokens === undefined) return undefined;
    const cacheWriteTokens = num(messageUsage?.['cache_creation_input_tokens']);
    const reasoningTokens = num(get(messageUsage, 'output_tokens_details', 'thinking_tokens'));
    const modelId = str(get(line, 'message', 'model'));
    const inferredWindow = modelId === undefined ? undefined : windowFromModelId(modelId);
    return {
      contextTokens: tokens,
      ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
      ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
      ...(inferredWindow === undefined ? {} : { contextWindow: inferredWindow }),
    };
  }
  if (line['type'] === 'result') {
    const window = contextWindowOf(line);
    return window === undefined || window <= 0 ? undefined : { contextWindow: window };
  }
  return undefined;
};

const commandsFrom = (line: Record<string, unknown>): { name: string; description: string }[] | undefined => {
  if (line['type'] !== 'system' || line['subtype'] !== 'init') return undefined;
  const raw = line['slash_commands'];
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((name): name is string => typeof name === 'string' && name !== '')
    .map((name) => ({ name, description: '' }));
};

// --- claude.ts ordered stream rules -----------------------------------------

interface EventOut {
  event: string;
  fields: Record<string, unknown>;
}

const classify = (line: Record<string, unknown>): EventOut => {
  const block = get(line, 'message', 'content', 0);
  const blockType = get(block, 'type');
  // Lifecycle.
  if (line['type'] === 'system' && line['subtype'] === 'init') {
    return {
      event: 'session.started',
      fields: { sessionId: str(line['session_id']), cwd: str(line['cwd']), model: str(line['model']) },
    };
  }
  // Assistant output; empty thinking is dropped before thinking.delta.
  if (line['type'] === 'assistant' && blockType === 'text') {
    return { event: 'text.delta', fields: { text: str(get(block, 'text')) } };
  }
  if (line['type'] === 'assistant' && blockType === 'thinking') {
    const text = get(block, 'thinking');
    if (typeof text === 'string' && text.trim() === '') return { event: 'drop', fields: {} };
    return { event: 'thinking.delta', fields: { text: str(text) } };
  }
  if (line['type'] === 'assistant' && blockType === 'tool_use') {
    return {
      event: 'tool.call',
      fields: { id: str(get(block, 'id')), name: str(get(block, 'name')), input: get(block, 'input') },
    };
  }
  // Tool results: the error rule is narrow and precedes the ok rule.
  if (line['type'] === 'user' && blockType === 'tool_result' && get(block, 'is_error') === true) {
    return {
      event: 'tool.result',
      fields: { id: str(get(block, 'tool_use_id')), status: 'failed', result: get(block, 'content') },
    };
  }
  if (line['type'] === 'user' && blockType === 'tool_result') {
    return {
      event: 'tool.result',
      fields: { id: str(get(block, 'tool_use_id')), status: 'ok', result: get(block, 'content') },
    };
  }
  // Narrow success turn.completed precedes the broad result error rule.
  if (line['type'] === 'result' && line['subtype'] === 'success') {
    return {
      event: 'turn.completed',
      fields: {
        stopReason: str(line['stop_reason']) ?? 'end_turn',
        'usage.inputTokens': num(get(line, 'usage', 'input_tokens')),
        'usage.contextTokens': promptTokensOf(line),
        'usage.contextWindow': contextWindowOf(line),
        structured: line['structured_output'],
      },
    };
  }
  if (line['type'] === 'result') {
    return {
      event: 'error',
      fields: { message: str(line['result']) ?? 'claude reported a failed result', fatal: true },
    };
  }
  return { event: 'raw', fields: {} };
};

// --- index.ts launch/env composition ----------------------------------------

interface LaunchOut {
  argv: string[];
  probeBinary: string;
  loginArgv: string[];
  env: Record<string, string>;
}

const launchConfig = (
  binaryOpt: string | undefined,
  extraArgs: string[],
  envOpt: Record<string, string> | undefined,
  configDirOpt: string | undefined,
): LaunchOut => {
  const baseArgv = ['claude', '-p', '--output-format', 'stream-json'];
  const baseBinary = 'claude';
  const binary = binaryOpt ?? baseBinary;
  const extra = extraArgs;
  const touched = binary !== baseBinary || extra.length > 0;
  const argv = touched ? [binary, ...baseArgv.slice(1), ...extra] : baseArgv;
  const probeBinary = touched ? binary : baseBinary;
  const loginArgv = touched ? [binary, 'auth', 'login'] : [baseBinary, 'auth', 'login'];
  const baseEnv: Record<string, string> = { ...(envOpt ?? {}) };
  const configDir = configDirOpt?.trim();
  const env = configDir ? { ...baseEnv, CLAUDE_CONFIG_DIR: configDir } : baseEnv;
  return { argv, probeBinary, loginArgv, env };
};

export const specRulesHold = () => {
  if (scenario.startsWith('auth_')) {
    if (scenario === 'auth_empty') return parseAuth('') === null;
    if (scenario === 'auth_bad_json') return parseAuth('not json') === null;
    if (scenario === 'auth_logged_out') return parseAuth('{"loggedIn":false}')?.state === 'unauthenticated';
    if (scenario === 'auth_api_key') {
      const r = parseAuth('{"loggedIn":true,"authMethod":"api_key","email":"a@example.com"}');
      return r?.state === 'authenticated' && r.mode === 'api-key' && r.account === 'a@example.com';
    }
    if (scenario === 'auth_oauth') {
      const r = parseAuth('{"loggedIn":true,"authMethod":"oauth","orgName":"Acme"}');
      return r?.mode === 'oauth-personal' && r.provider === 'oauth' && r.account === 'Acme';
    }
    return parseAuth('{"loggedIn":"maybe"}') === null;
  }
  if (scenario.startsWith('quota_')) {
    if (scenario === 'quota_unified') {
      const windows =
        quotaWindows({
          type: 'rate_limit_event',
          rate_limit_info: {
            unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 100, status: 'warning' } },
          },
        }) ?? [];
      return (
        windows.length === 1 &&
        windows[0]?.usedPercent === 50 &&
        windows[0]?.windowSeconds === 18000 &&
        windows[0]?.resetsAt === 100000 &&
        windows[0]?.status === 'warning'
      );
    }
    if (scenario === 'quota_empty_entry') {
      return (
        (
          quotaWindows({
            type: 'rate_limit_event',
            rate_limit_info: { unifiedWindows: { five_hour: {} } },
          }) ?? []
        ).length === 0
      );
    }
    if (scenario === 'quota_fallback') {
      const windows =
        quotaWindows({
          type: 'rate_limit_event',
          rate_limit_info: { rateLimitType: 'seven_day', resetsAt: 100, status: 'rejected' },
        }) ?? [];
      return (
        windows.length === 1 &&
        windows[0]?.limitType === 'seven_day' &&
        windows[0]?.windowSeconds === 604800 &&
        windows[0]?.resetsAt === 100000 &&
        windows[0]?.status === 'rejected'
      );
    }
    if (scenario === 'quota_empty') {
      return quotaWindows({ type: 'rate_limit_event', rate_limit_info: {} }) === undefined;
    }
    if (scenario === 'quota_unknown_label') {
      const windows =
        quotaWindows({
          type: 'rate_limit_event',
          rate_limit_info: { unifiedWindows: { constructor: { utilization: 1.5 } } },
        }) ?? [];
      return (
        windows.length === 1 && windows[0]?.usedPercent === 100 && windows[0]?.windowSeconds === undefined
      );
    }
    return quotaWindows({ type: 'assistant' }) === undefined;
  }
  if (scenario.startsWith('tokens_')) {
    if (scenario === 'tokens_sum') {
      return (
        promptTokensFrom({ input_tokens: 10, cache_creation_input_tokens: 2, cache_read_input_tokens: 5 }) ===
        17
      );
    }
    if (scenario === 'tokens_partial') return promptTokensFrom({ input_tokens: 3 }) === 3;
    if (scenario === 'tokens_last_iteration') {
      return (
        promptTokensOf({
          usage: {
            input_tokens: 4,
            cache_creation_input_tokens: 13085,
            cache_read_input_tokens: 31889,
            iterations: [
              { input_tokens: 2, cache_creation_input_tokens: 13001, cache_read_input_tokens: 9444 },
              { input_tokens: 2, cache_creation_input_tokens: 84, cache_read_input_tokens: 22445 },
            ],
          },
        }) === 22531
      );
    }
    return promptTokensFrom({}) === undefined;
  }
  if (scenario === 'context_window_max_tokens') {
    return (
      contextWindowOf({
        modelUsage: {
          small: { inputTokens: 10, contextWindow: 1000 },
          big: { inputTokens: 30, cacheReadInputTokens: 10, contextWindow: 2000 },
        },
      }) === 2000
    );
  }
  if (scenario === 'context_window_per_turn') {
    return (
      contextWindowOf({
        modelUsage: {
          old: { inputTokens: 900, cacheReadInputTokens: 300000, contextWindow: 200000 },
          next: { inputTokens: 2, cacheReadInputTokens: 1000, contextWindow: 1000000 },
        },
        model_usage_since_last_result: {
          next: { inputTokens: 2, cacheReadInputTokens: 1000, contextWindow: 1000000 },
        },
      }) === 1000000
    );
  }
  if (scenario === 'context_window_1m_suffix') {
    return (
      contextWindowOf({
        model_usage_since_last_result: { 'claude-opus-4-6[1m]': { inputTokens: 2 } },
      }) === 1000000
    );
  }
  if (scenario === 'usage_assistant') {
    const u = usageSideband({
      type: 'assistant',
      message: {
        usage: {
          input_tokens: 7,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 1,
          output_tokens_details: { thinking_tokens: 2 },
        },
      },
    });
    return u?.['contextTokens'] === 11 && u?.['cacheWriteTokens'] === 1 && u?.['reasoningTokens'] === 2;
  }
  if (scenario === 'usage_assistant_1m') {
    const u = usageSideband({
      type: 'assistant',
      message: { model: 'claude-opus-4-6[1m]', usage: { input_tokens: 7 } },
    });
    const plain = usageSideband({
      type: 'assistant',
      message: { model: 'claude-opus-5-5', usage: { input_tokens: 7 } },
    });
    return u?.['contextWindow'] === 1000000 && plain?.['contextWindow'] === undefined;
  }
  if (scenario === 'usage_child_skipped') {
    return (
      usageSideband({
        type: 'assistant',
        parent_tool_use_id: 'tool1',
        message: { usage: { input_tokens: 7 } },
      }) === undefined
    );
  }
  if (scenario === 'usage_result_window') {
    const u = usageSideband({
      type: 'result',
      modelUsage: { m: { inputTokens: 1, contextWindow: 2000 } },
    });
    const zero = usageSideband({
      type: 'result',
      modelUsage: { m: { inputTokens: 1, contextWindow: 0 } },
    });
    return u?.['contextWindow'] === 2000 && zero === undefined;
  }
  if (scenario === 'commands_filter') {
    const commands = commandsFrom({
      type: 'system',
      subtype: 'init',
      slash_commands: ['compact', '', 7, 'review'],
    });
    return commands?.length === 2 && commands[0]?.name === 'compact' && commands[1]?.name === 'review';
  }
  if (scenario === 'rules_session_started') {
    const r = classify({ type: 'system', subtype: 'init', session_id: 's1', cwd: '/w', model: 'm' });
    return r.event === 'session.started' && r.fields['sessionId'] === 's1' && r.fields['model'] === 'm';
  }
  if (scenario === 'rules_text') {
    const r = classify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } });
    return r.event === 'text.delta' && r.fields['text'] === 'hi';
  }
  if (scenario === 'rules_empty_thinking_drop') {
    const r = classify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '   ' }] } });
    return r.event === 'drop';
  }
  if (scenario === 'rules_thinking') {
    const r = classify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'deep' }] } });
    return r.event === 'thinking.delta' && r.fields['text'] === 'deep';
  }
  if (scenario === 'rules_tool_call') {
    const r = classify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
    });
    return r.event === 'tool.call' && r.fields['id'] === 't1' && r.fields['name'] === 'Bash';
  }
  if (scenario === 'rules_tool_result_failed') {
    const r = classify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'bad' }] },
    });
    return r.event === 'tool.result' && r.fields['status'] === 'failed';
  }
  if (scenario === 'rules_tool_result_ok') {
    const r = classify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'good' }] },
    });
    return r.event === 'tool.result' && r.fields['status'] === 'ok';
  }
  if (scenario === 'rules_result_success') {
    const r = classify({
      type: 'result',
      subtype: 'success',
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, cache_read_input_tokens: 5 },
      structured_output: { ok: true },
    });
    return (
      r.event === 'turn.completed' &&
      r.fields['stopReason'] === 'end_turn' &&
      r.fields['usage.contextTokens'] === 15 &&
      r.fields['structured'] !== undefined
    );
  }
  if (scenario === 'rules_result_error') {
    const r = classify({ type: 'result', subtype: 'error_during_execution', result: 'boom' });
    return r.event === 'error' && r.fields['message'] === 'boom' && r.fields['fatal'] === true;
  }
  if (scenario === 'launch_default') {
    const c = launchConfig(undefined, [], undefined, undefined);
    return (
      c.argv.join(' ') === 'claude -p --output-format stream-json' &&
      c.probeBinary === 'claude' &&
      c.loginArgv.join(' ') === 'claude auth login'
    );
  }
  if (scenario === 'launch_custom_binary') {
    const c = launchConfig('/opt/claude', [], undefined, undefined);
    return (
      c.argv.join(' ') === '/opt/claude -p --output-format stream-json' &&
      c.probeBinary === '/opt/claude' &&
      c.loginArgv.join(' ') === '/opt/claude auth login'
    );
  }
  if (scenario === 'launch_extra_args') {
    const c = launchConfig('claude', ['--debug'], undefined, undefined);
    return c.argv.join(' ') === 'claude -p --output-format stream-json --debug';
  }
  if (scenario === 'env_config_dir') {
    const c = launchConfig('claude', [], { FOO: '1' }, '  /cfg  ');
    return c.env['CLAUDE_CONFIG_DIR'] === '/cfg' && c.env['FOO'] === '1';
  }
  const c = launchConfig('claude', [], { FOO: '1' }, '   ');
  return c.env['CLAUDE_CONFIG_DIR'] === undefined && c.env['FOO'] === '1';
};
