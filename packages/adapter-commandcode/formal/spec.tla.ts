/**
 * MODELED — mirrors the Command Code adapter surface not covered by
 * `rules.tla.ts`/`tasks.tla.ts`:
 *   - `packages/adapter-commandcode/src/commandcode-frames.ts`
 *     (`textFromContent`, `textFromUpdate`);
 *   - `packages/adapter-commandcode/src/commandcode.ts` uncovered helpers
 *     (`commandCodePermissionFields`, `parseCommandCodeAuthStatus`,
 *     `commandCodeCompactFromTurn`, `COMMAND_CODE_PROBE_AUTH` and the static
 *     `commandCodeAcpSpec` wiring: capabilities, attention, permission modes,
 *     mode/model config-option methods, compact/task/marker bindings, auth),
 *     with metadata/args/paths from `src/descriptor.ts` and canonical protocol
 *     `parseJson`;
 *   - `packages/adapter-commandcode/src/index.ts` `commandCodeAcpSpecFor`
 *     binary/probe/login/extra-arg rewriting.
 * Those modules import `@dirijen/acp`/`@dirijen/harness-kit`/`@dirijen/platform`
 * and pull Node built-ins TLA-ts cannot load, so the rules are replicated.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: literal scenario enum; fixed literal frame/toolCall/auth/compact
 * fixtures; launch option arrays are length ≤2.
 * No constraints or symmetry reductions.
 * Properties: textFromContent block/string extraction and textFromUpdate
 * content-over-rawOutput / rawOutput key precedence; permission detail/command/
 * path fallbacks; auth stdout JSON/object/mode/source/account/provider/reason
 * precedence and label sanitization; compact failure vs completed tokensBefore/
 * tokensAfter/contextWindow/usage synthesis; probe check order/shape and static
 * spec wiring; commandCodeAcpSpecFor binary/probe/login/extra-arg rewriting.
 * Exclusions: ACP JSON-RPC transport/session runtime, process spawning,
 * filesystem auth files (`~/.commandcode/auth.json`), network/CLI probes, exact
 * `sanitizeAuthLabel` ANSI escape handling beyond the modeled strings, secret
 * ingestion, `createAdapter` env/auth wrapper composition from
 * `@dirijen/protocol`/`@dirijen/acp`, real `configOptionsFromAcp`/`planFromAcp`
 * projections (rules.tla.ts covers the marker predicates).
 *
 * @covers packages/adapter-commandcode/src/commandcode.ts packages/adapter-commandcode/src/commandcode-frames.ts packages/adapter-commandcode/src/index.ts packages/adapter-commandcode/src/descriptor.ts
 */
type Scenario =
  | 'frames_content_string'
  | 'frames_content_blocks_nested'
  | 'frames_content_invalid'
  | 'frames_update_content_precedence'
  | 'frames_update_raw_string'
  | 'frames_update_raw_object_priority'
  | 'frames_update_raw_absent'
  | 'permission_full'
  | 'permission_fallback_cmd_path'
  | 'permission_missing_nonstring'
  | 'auth_empty'
  | 'auth_bad_json'
  | 'auth_non_object'
  | 'auth_logout_flags'
  | 'auth_exit_code_three'
  | 'auth_api_key_source'
  | 'auth_nested_source'
  | 'auth_oauth_user'
  | 'auth_account_string_fallback'
  | 'auth_flag_true_only'
  | 'auth_source_only'
  | 'auth_unknown_null'
  | 'auth_token_label_rejected'
  | 'auth_logout_reason_sanitized_default'
  | 'auth_provider_source_fallback'
  | 'auth_label_collapse_truncate'
  | 'auth_state_status_precedence'
  | 'auth_label_precedence'
  | 'auth_out_precedence_over_in'
  | 'compact_failed_error'
  | 'compact_failed_stop_reason'
  | 'compact_completed_usage_update'
  | 'compact_completed_turn_usage_fallback'
  | 'compact_completed_no_usage'
  | 'compact_completed_only_window'
  | 'compact_completed_zero_tokens'
  | 'compact_completed_turn_usage_only'
  | 'spec_probe_auth'
  | 'spec_static_config'
  | 'launch_default'
  | 'launch_custom_binary'
  | 'launch_extra_args'
  | 'launch_binary_and_extra_args';

let scenario: Scenario = 'frames_content_string';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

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

// harness-kit sanitizeAuthLabel over the modeled label shapes.
const sanitizeAuthLabel = (raw: string | undefined, maxLen = 80): string | undefined => {
  if (!raw) return undefined;
  const stripped = raw
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matches harness-kit ANSI escape stripping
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

// textFromContent.
const textFromContent = (content: unknown): string | undefined => {
  if (typeof content === 'string') return content === '' ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    const block = obj(item);
    if (!block) continue;
    if (block['type'] === 'text' && typeof block['text'] === 'string' && block['text'] !== '') {
      parts.push(block['text']);
      continue;
    }
    if (block['type'] === 'content') {
      const inner = obj(block['content']);
      if (inner?.['type'] === 'text' && typeof inner['text'] === 'string' && inner['text'] !== '') {
        parts.push(inner['text']);
      }
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
};

// textFromUpdate.
const textFromUpdate = (update: Record<string, unknown>): string | undefined => {
  const content = textFromContent(update['content']);
  if (content !== undefined) return content;
  const raw = update['rawOutput'];
  if (typeof raw === 'string') return raw === '' ? undefined : raw;
  const record = obj(raw);
  if (!record) return undefined;
  for (const key of ['output', 'stdout', 'stderr', 'error', 'text', 'message', 'result']) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
};

// commandCodePermissionFields.
const permissionFields = {
  detail: (toolCall: Record<string, unknown>) => str(get(toolCall, 'title')),
  command: (toolCall: Record<string, unknown>) =>
    str(get(toolCall, 'rawInput', 'command')) ?? str(get(toolCall, 'rawInput', 'cmd')),
  path: (toolCall: Record<string, unknown>) =>
    str(get(toolCall, 'locations', 0, 'path')) ?? str(get(toolCall, 'rawInput', 'path')),
};

interface AuthOut {
  state: string;
  mode?: string;
  reason?: string;
  account?: string;
  provider?: string;
}

// parseCommandCodeAuthStatus.
const parseAuthStatus = (result: { stdout: string; stderr: string; exitCode: number }): AuthOut | null => {
  const raw = result.stdout.trim();
  if (raw === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const record = obj(parsed);
  if (!record) return null;
  const source = str(record['source']) ?? str(get(record, 'auth', 'source'));
  const mode = source?.includes('COMMAND_CODE_API_KEY') === true ? 'api-key' : 'oauth-personal';
  const state = str(record['state']) ?? str(record['status']);
  const explicitlyOut =
    record['authenticated'] === false ||
    record['signedIn'] === false ||
    record['loggedIn'] === false ||
    state === 'unauthenticated' ||
    state === 'not_authenticated' ||
    result.exitCode === 3;
  if (explicitlyOut) {
    const reason =
      sanitizeAuthLabel(str(record['reason']) ?? str(record['message'])) ?? 'Not signed in to Command Code';
    return { state: 'unauthenticated', reason };
  }
  const user = obj(record['user']) ?? obj(record['account']);
  const label = sanitizeAuthLabel(
    str(record['userName']) ??
      str(record['username']) ??
      str(record['name']) ??
      str(record['email']) ??
      str(get(user, 'userName')) ??
      str(get(user, 'username')) ??
      str(get(user, 'name')) ??
      str(get(user, 'email')) ??
      (typeof record['account'] === 'string' ? record['account'] : undefined),
  );
  const explicitlyIn =
    record['authenticated'] === true ||
    record['signedIn'] === true ||
    record['loggedIn'] === true ||
    state === 'authenticated' ||
    user !== undefined ||
    label !== undefined ||
    source !== undefined;
  if (!explicitlyIn) return null;
  return {
    state: 'authenticated',
    mode,
    ...(label === undefined ? {} : { account: label }),
    ...(source === undefined ? {} : { provider: `source:${sanitizeAuthLabel(source) ?? 'configured'}` }),
  };
};

interface EventOut {
  type: string;
  [key: string]: unknown;
}

interface CompactTurnInput {
  stopReason: string;
  hadError: boolean;
  usageUpdate?: { contextTokens?: number; contextWindow?: number };
  turnUsage?: { inputTokens?: number; outputTokens?: number; contextWindow?: number };
}

// commandCodeCompactFromTurn.
const compactFromTurn = (result: CompactTurnInput): EventOut[] => {
  if (result.hadError || result.stopReason !== 'end_turn') {
    return [{ type: 'compaction', status: 'failed' }];
  }
  const usage = result.usageUpdate;
  const contextWindow = usage?.contextWindow ?? result.turnUsage?.contextWindow;
  const tokensAfter = usage?.contextTokens ?? result.turnUsage?.outputTokens;
  const tokensBefore = result.turnUsage?.inputTokens;
  const events: EventOut[] = [
    {
      type: 'compaction',
      status: 'completed',
      ...(tokensBefore === undefined ? {} : { tokensBefore }),
      ...(tokensAfter === undefined ? {} : { tokensAfter }),
    },
  ];
  if (tokensAfter !== undefined || contextWindow !== undefined) {
    events.push({
      type: 'usage',
      ...(tokensAfter === undefined ? {} : { contextTokens: tokensAfter }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
    });
  }
  return events;
};

const MODE_MAP: Record<string, string> = {
  ask: 'default',
  'accept-edits': 'auto-accept',
  plan: 'plan',
  bypass: 'bypass',
  'dont-ask': 'dont-ask',
};

const probeAuthSpec = (): Record<string, unknown> => ({
  kind: 'anyOf',
  checks: [
    { kind: 'env', names: ['COMMAND_CODE_API_KEY'], mode: 'api-key' },
    {
      kind: 'file',
      path: '~/.commandcode/auth.json',
      nonEmptyJson: true,
      mode: 'oauth-personal',
    },
    {
      kind: 'command',
      args: ['status', '--json'],
      timeoutMs: 5000,
      parse: 'parseCommandCodeAuthStatus',
    },
  ],
});

const commandCodeSpecMirror = (): Record<string, unknown> => ({
  id: 'commandcode',
  name: 'Command Code',
  homepage: 'https://commandcode.ai',
  tier: 'T0',
  probe: {
    binary: 'command-code',
    version: { args: ['--version'], regex: 'version' },
    auth: probeAuthSpec(),
  },
  login: { argv: ['command-code', 'login'] },
  argv: ['command-code', 'acp'],
  capabilities: {
    streaming: true,
    resume: true,
    mcp: true,
    login: true,
    effort: true,
    config: true,
  },
  attention: {
    structured: true,
    kinds: ['permission'],
    persistence: 'none',
    policyBinding: false,
    onNoAnswer: 'deny',
    permission: permissionFields,
  },
  permissions: { modes: { ...MODE_MAP } },
  modes: {
    set: {
      method: 'session/set_mode',
      sampleParams: { sessionId: 'ses-1', modeId: 'default' },
    },
  },
  models: {
    list: { args: ['--list-models'], parse: 'parseCommandCodeModels' },
    set: {
      method: 'session/set_config_option',
      sampleParams: {
        sessionId: 'ses-1',
        configId: 'model',
        value: 'acme/model-one',
      },
    },
  },
  compact: { prompt: '/compact', holdPromptUsage: true },
  markers: ['commandCodeConfigOptionMarker', 'commandCodePlanMarker'],
  markersFor: ['createCommandCodeSubagentMarker', 'createCommandCodeTaskMarker'],
  taskLiveness: { pidFromUpdate: 'commandCodeTaskPid' },
  auth: {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: true,
  },
  nativeSessions: 'listCommandCodeSessions',
  nativeHistory: 'readCommandCodeHistory',
  listCommands: 'listCommandCodeCommands',
});

interface LaunchOut {
  argv: string[];
  probeBinary: string;
  loginArgv: string[];
}

// commandCodeAcpSpecFor.
const launchConfig = (options: { binary?: string; extraArgs?: string[] }): LaunchOut => {
  const baseArgv = ['command-code', 'acp'];
  const baseLoginArgv = ['command-code', 'login'];
  const baseBinary = baseArgv[0] ?? 'command-code';
  const binary = options.binary ?? baseBinary;
  const extra = options.extraArgs ?? [];
  const argv: string[] = [binary];
  for (const arg of baseArgv.slice(1)) argv.push(arg);
  for (const arg of extra) argv.push(arg);
  const loginArgv: string[] = [binary];
  for (const arg of baseLoginArgv.slice(1)) loginArgv.push(arg);
  return { argv, probeBinary: binary, loginArgv };
};

const eqList = (left: Array<string>, right: Array<string>): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
};

// --- invariants --------------------------------------------------------------

export const frameRulesHold = () => {
  if (scenario === 'frames_content_string') {
    return (
      textFromContent('hello') === 'hello' &&
      textFromContent('') === undefined &&
      textFromContent(7) === undefined
    );
  }
  if (scenario === 'frames_content_blocks_nested') {
    const joined = textFromContent([
      { type: 'text', text: 'first' },
      { type: 'text', text: '' },
      { type: 'content', content: { type: 'text', text: 'second' } },
      { type: 'content', content: { type: 'image' } },
      7,
      null,
    ]);
    return joined === 'first\nsecond' && textFromContent([]) === undefined;
  }
  if (scenario === 'frames_content_invalid') {
    return (
      textFromContent(null) === undefined &&
      textFromContent({}) === undefined &&
      textFromContent([1, 'x']) === undefined
    );
  }
  if (scenario === 'frames_update_content_precedence') {
    return (
      textFromUpdate({ content: 'from-content', rawOutput: 'from-output' }) === 'from-content' &&
      textFromUpdate({
        content: [{ type: 'text', text: 'block' }],
        rawOutput: 'raw',
      }) === 'block' &&
      textFromUpdate({ content: '', rawOutput: 'raw' }) === 'raw'
    );
  }
  if (scenario === 'frames_update_raw_string') {
    return (
      textFromUpdate({ rawOutput: 'raw' }) === 'raw' &&
      textFromUpdate({ rawOutput: '' }) === undefined &&
      textFromUpdate({ content: [], rawOutput: 'next' }) === 'next'
    );
  }
  if (scenario === 'frames_update_raw_object_priority') {
    const out1 = textFromUpdate({ rawOutput: { output: 'o', stdout: 's' } });
    const out2 = textFromUpdate({
      rawOutput: { output: '', stdout: 's', stderr: 'e' },
    });
    const out3 = textFromUpdate({
      rawOutput: { output: 7, stdout: '', stderr: '', error: 'e', text: 't' },
    });
    const out4 = textFromUpdate({
      rawOutput: { output: '', stdout: '', stderr: '', error: '', text: 't', message: 'm', result: 'r' },
    });
    const out5 = textFromUpdate({ rawOutput: { message: 'm', result: 'r' } });
    const out6 = textFromUpdate({ rawOutput: { result: 'r' } });
    return (
      out1 === 'o' &&
      out2 === 's' &&
      out3 === 'e' &&
      out4 === 't' &&
      out5 === 'm' &&
      out6 === 'r' &&
      textFromUpdate({ rawOutput: { output: 7 } }) === undefined
    );
  }
  if (scenario === 'frames_update_raw_absent') {
    return (
      textFromUpdate({}) === undefined &&
      textFromUpdate({ rawOutput: null }) === undefined &&
      textFromUpdate({ rawOutput: [1] }) === undefined
    );
  }
  return true;
};

export const permissionRulesHold = () => {
  if (scenario === 'permission_full') {
    const toolCall = {
      title: 'Shell: ls',
      rawInput: { command: 'ls' },
      locations: [{ path: '/workspace' }],
    };
    return (
      permissionFields.detail(toolCall) === 'Shell: ls' &&
      permissionFields.command(toolCall) === 'ls' &&
      permissionFields.path(toolCall) === '/workspace'
    );
  }
  if (scenario === 'permission_fallback_cmd_path') {
    const toolCall = {
      title: '',
      rawInput: { cmd: 'pwd', path: '/tmp/x' },
      locations: [{ path: '' }],
    };
    const other = {
      rawInput: { command: 'ls', cmd: 'ignored' },
      locations: [{ path: 7 }],
    };
    return (
      permissionFields.detail(toolCall) === undefined &&
      permissionFields.command(toolCall) === 'pwd' &&
      permissionFields.path(toolCall) === '/tmp/x' &&
      permissionFields.command(other) === 'ls' &&
      permissionFields.path(other) === undefined
    );
  }
  if (scenario === 'permission_missing_nonstring') {
    const empty = {};
    const weird = {
      title: 7,
      rawInput: { command: 7, cmd: '', path: '' },
      locations: [],
    };
    return (
      permissionFields.detail(empty) === undefined &&
      permissionFields.command(empty) === undefined &&
      permissionFields.path(empty) === undefined &&
      permissionFields.detail(weird) === undefined &&
      permissionFields.command(weird) === undefined &&
      permissionFields.path(weird) === undefined
    );
  }
  return true;
};

export const authRulesHold = () => {
  if (!scenario.startsWith('auth_')) return true;
  if (scenario === 'auth_empty') {
    return parseAuthStatus({ stdout: '', stderr: 'ignored', exitCode: 0 }) === null;
  }
  if (scenario === 'auth_bad_json') {
    return parseAuthStatus({ stdout: 'not json', stderr: '', exitCode: 0 }) === null;
  }
  if (scenario === 'auth_non_object') {
    return (
      parseAuthStatus({ stdout: '[]', stderr: '', exitCode: 0 }) === null &&
      parseAuthStatus({ stdout: '42', stderr: '', exitCode: 0 }) === null &&
      parseAuthStatus({ stdout: 'null', stderr: '', exitCode: 0 }) === null
    );
  }
  if (scenario === 'auth_logout_flags') {
    const a = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: false, reason: 'bye' }),
      stderr: '',
      exitCode: 0,
    });
    const b = parseAuthStatus({
      stdout: JSON.stringify({ signedIn: false }),
      stderr: '',
      exitCode: 0,
    });
    const c = parseAuthStatus({
      stdout: JSON.stringify({ loggedIn: false, message: 'expired' }),
      stderr: '',
      exitCode: 0,
    });
    return (
      a?.state === 'unauthenticated' &&
      a.reason === 'bye' &&
      b?.state === 'unauthenticated' &&
      b.reason === 'Not signed in to Command Code' &&
      c?.reason === 'expired'
    );
  }
  if (scenario === 'auth_exit_code_three') {
    const out = parseAuthStatus({
      stdout: JSON.stringify({ user: 'Alice' }),
      stderr: '',
      exitCode: 3,
    });
    const stateOut = parseAuthStatus({
      stdout: JSON.stringify({ status: 'not_authenticated' }),
      stderr: '',
      exitCode: 0,
    });
    return (
      out?.state === 'unauthenticated' &&
      out.reason === 'Not signed in to Command Code' &&
      stateOut?.state === 'unauthenticated'
    );
  }
  if (scenario === 'auth_api_key_source') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ source: 'COMMAND_CODE_API_KEY', authenticated: true }),
      stderr: '',
      exitCode: 0,
    });
    return (
      auth?.state === 'authenticated' &&
      auth.mode === 'api-key' &&
      auth.provider === 'source:COMMAND_CODE_API_KEY' &&
      auth.account === undefined
    );
  }
  if (scenario === 'auth_nested_source') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ auth: { source: 'env:COMMAND_CODE_API_KEY' } }),
      stderr: '',
      exitCode: 0,
    });
    return (
      auth?.state === 'authenticated' &&
      auth.mode === 'api-key' &&
      auth.provider === 'source:env:COMMAND_CODE_API_KEY'
    );
  }
  if (scenario === 'auth_oauth_user') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({
        state: 'authenticated',
        user: { email: 'user@example.com' },
      }),
      stderr: '',
      exitCode: 0,
    });
    return (
      auth?.state === 'authenticated' &&
      auth.mode === 'oauth-personal' &&
      auth.account === 'user@example.com' &&
      auth.provider === undefined
    );
  }
  if (scenario === 'auth_account_string_fallback') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ account: 'acme' }),
      stderr: '',
      exitCode: 0,
    });
    return auth?.state === 'authenticated' && auth.account === 'acme';
  }
  if (scenario === 'auth_flag_true_only') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ loggedIn: true }),
      stderr: '',
      exitCode: 0,
    });
    return (
      auth?.state === 'authenticated' &&
      auth.mode === 'oauth-personal' &&
      auth.account === undefined &&
      auth.provider === undefined
    );
  }
  if (scenario === 'auth_source_only') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ source: 'configured' }),
      stderr: '',
      exitCode: 0,
    });
    return (
      auth?.state === 'authenticated' &&
      auth.mode === 'oauth-personal' &&
      auth.provider === 'source:configured'
    );
  }
  if (scenario === 'auth_unknown_null') {
    return (
      parseAuthStatus({ stdout: '{}', stderr: '', exitCode: 0 }) === null &&
      parseAuthStatus({
        stdout: JSON.stringify({ foo: 'bar' }),
        stderr: '',
        exitCode: 0,
      }) === null
    );
  }
  if (scenario === 'auth_token_label_rejected') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: true, userName: 'sk-secret-token' }),
      stderr: '',
      exitCode: 0,
    });
    return auth?.state === 'authenticated' && auth.account === undefined && auth.provider === undefined;
  }
  if (scenario === 'auth_logout_reason_sanitized_default') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: false, reason: '  sk-secret  ' }),
      stderr: '',
      exitCode: 0,
    });
    return auth?.state === 'unauthenticated' && auth.reason === 'Not signed in to Command Code';
  }
  if (scenario === 'auth_provider_source_fallback') {
    const auth = parseAuthStatus({
      stdout: JSON.stringify({ source: 'sk-secret-token' }),
      stderr: '',
      exitCode: 0,
    });
    return (
      auth?.state === 'authenticated' &&
      auth.mode === 'oauth-personal' &&
      auth.provider === 'source:configured'
    );
  }
  if (scenario === 'auth_label_collapse_truncate') {
    const collapsed = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: true, userName: '  Acme   Corp  ' }),
      stderr: '',
      exitCode: 0,
    });
    const long = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: true, userName: 'word '.repeat(30) }),
      stderr: '',
      exitCode: 0,
    });
    const label = long?.account ?? '';
    return (
      collapsed?.account === 'Acme Corp' &&
      label.length === 80 &&
      label.endsWith('...') &&
      label.startsWith('word word')
    );
  }
  if (scenario === 'auth_state_status_precedence') {
    const a = parseAuthStatus({
      stdout: JSON.stringify({ state: 'authenticated', status: 'unauthenticated' }),
      stderr: '',
      exitCode: 0,
    });
    const b = parseAuthStatus({
      stdout: JSON.stringify({ status: 'unauthenticated' }),
      stderr: '',
      exitCode: 0,
    });
    return a?.state === 'authenticated' && b?.state === 'unauthenticated';
  }
  if (scenario === 'auth_label_precedence') {
    const first = parseAuthStatus({
      stdout: JSON.stringify({
        authenticated: true,
        userName: 'first',
        username: 'second',
        name: 'third',
        email: 'fourth',
      }),
      stderr: '',
      exitCode: 0,
    });
    const second = parseAuthStatus({
      stdout: JSON.stringify({
        authenticated: true,
        userName: '',
        username: 'second',
        user: { name: 'nested' },
      }),
      stderr: '',
      exitCode: 0,
    });
    return first?.account === 'first' && second?.account === 'second';
  }
  if (scenario === 'auth_out_precedence_over_in') {
    const out = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: true, signedIn: false }),
      stderr: '',
      exitCode: 0,
    });
    const inside = parseAuthStatus({
      stdout: JSON.stringify({ authenticated: true }),
      stderr: '',
      exitCode: 0,
    });
    return out?.state === 'unauthenticated' && inside?.state === 'authenticated';
  }
  return true;
};

export const compactRulesHold = () => {
  if (!scenario.startsWith('compact_')) return true;
  if (scenario === 'compact_failed_error') {
    const events = compactFromTurn({ stopReason: 'end_turn', hadError: true });
    return events.length === 1 && events[0]?.['type'] === 'compaction' && events[0]?.['status'] === 'failed';
  }
  if (scenario === 'compact_failed_stop_reason') {
    const cancelled = compactFromTurn({ stopReason: 'cancelled', hadError: false });
    const error = compactFromTurn({ stopReason: 'error', hadError: false });
    return (
      cancelled.length === 1 &&
      cancelled[0]?.['status'] === 'failed' &&
      error.length === 1 &&
      error[0]?.['status'] === 'failed'
    );
  }
  if (scenario === 'compact_completed_usage_update') {
    const events = compactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      usageUpdate: { contextTokens: 2000, contextWindow: 200000 },
      turnUsage: { inputTokens: 9000, outputTokens: 1000, contextWindow: 190000 },
    });
    const compaction = events[0];
    const usage = events[1];
    return (
      events.length === 2 &&
      compaction?.['type'] === 'compaction' &&
      compaction['status'] === 'completed' &&
      compaction['tokensBefore'] === 9000 &&
      compaction['tokensAfter'] === 2000 &&
      usage?.['type'] === 'usage' &&
      usage['contextTokens'] === 2000 &&
      usage['contextWindow'] === 200000
    );
  }
  if (scenario === 'compact_completed_turn_usage_fallback') {
    const events = compactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      usageUpdate: { contextWindow: 1000 },
      turnUsage: { inputTokens: 10, outputTokens: 5, contextWindow: 200 },
    });
    return (
      events.length === 2 &&
      events[0]?.['tokensBefore'] === 10 &&
      events[0]?.['tokensAfter'] === 5 &&
      events[1]?.['contextTokens'] === 5 &&
      events[1]?.['contextWindow'] === 1000
    );
  }
  if (scenario === 'compact_completed_no_usage') {
    const events = compactFromTurn({ stopReason: 'end_turn', hadError: false });
    return (
      events.length === 1 &&
      events[0]?.['status'] === 'completed' &&
      events[0]?.['tokensBefore'] === undefined &&
      events[0]?.['tokensAfter'] === undefined
    );
  }
  if (scenario === 'compact_completed_only_window') {
    const events = compactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      usageUpdate: { contextWindow: 1000 },
    });
    return (
      events.length === 2 &&
      events[0]?.['tokensAfter'] === undefined &&
      events[1]?.['type'] === 'usage' &&
      events[1]?.['contextTokens'] === undefined &&
      events[1]?.['contextWindow'] === 1000
    );
  }
  if (scenario === 'compact_completed_zero_tokens') {
    const events = compactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      usageUpdate: { contextTokens: 0, contextWindow: 0 },
      turnUsage: { inputTokens: 1, outputTokens: 9, contextWindow: 100 },
    });
    return (
      events.length === 2 &&
      events[0]?.['tokensBefore'] === 1 &&
      events[0]?.['tokensAfter'] === 0 &&
      events[1]?.['contextTokens'] === 0 &&
      events[1]?.['contextWindow'] === 0
    );
  }
  if (scenario === 'compact_completed_turn_usage_only') {
    const events = compactFromTurn({
      stopReason: 'end_turn',
      hadError: false,
      turnUsage: { inputTokens: 3, outputTokens: 4, contextWindow: 100 },
    });
    return (
      events.length === 2 &&
      events[0]?.['tokensBefore'] === 3 &&
      events[0]?.['tokensAfter'] === 4 &&
      events[1]?.['contextTokens'] === 4 &&
      events[1]?.['contextWindow'] === 100
    );
  }
  return true;
};

export const specWiringRulesHold = () => {
  if (scenario === 'spec_probe_auth') {
    const probe = probeAuthSpec();
    const checks = probe['checks'];
    const envCheck = Array.isArray(checks) ? obj(checks[0]) : undefined;
    const fileCheck = Array.isArray(checks) ? obj(checks[1]) : undefined;
    const commandCheck = Array.isArray(checks) ? obj(checks[2]) : undefined;
    const envNames = envCheck?.['names'];
    const commandArgs = commandCheck?.['args'];
    return (
      probe['kind'] === 'anyOf' &&
      Array.isArray(checks) &&
      checks.length === 3 &&
      envCheck?.['kind'] === 'env' &&
      envCheck?.['mode'] === 'api-key' &&
      Array.isArray(envNames) &&
      envNames.length === 1 &&
      envNames[0] === 'COMMAND_CODE_API_KEY' &&
      fileCheck?.['kind'] === 'file' &&
      fileCheck?.['path'] === '~/.commandcode/auth.json' &&
      fileCheck?.['nonEmptyJson'] === true &&
      fileCheck?.['mode'] === 'oauth-personal' &&
      commandCheck?.['kind'] === 'command' &&
      commandCheck?.['timeoutMs'] === 5000 &&
      commandCheck?.['parse'] === 'parseCommandCodeAuthStatus' &&
      Array.isArray(commandArgs) &&
      commandArgs.length === 2 &&
      commandArgs[0] === 'status' &&
      commandArgs[1] === '--json'
    );
  }
  if (scenario === 'spec_static_config') {
    const spec = commandCodeSpecMirror();
    const capabilities = obj(spec['capabilities']);
    const attention = obj(spec['attention']);
    const permissions = obj(spec['permissions']);
    const modes = obj(permissions?.['modes']);
    const modesSet = obj(obj(spec['modes'])?.['set']);
    const models = obj(spec['models']);
    const list = obj(models?.['list']);
    const set = obj(models?.['set']);
    const compact = obj(spec['compact']);
    const taskLiveness = obj(spec['taskLiveness']);
    const auth = obj(spec['auth']);
    const markers = spec['markers'];
    const markersFor = spec['markersFor'];
    const argv = spec['argv'];
    const login = obj(spec['login']);
    const loginArgv = login?.['argv'];
    return (
      spec['id'] === 'commandcode' &&
      spec['name'] === 'Command Code' &&
      spec['tier'] === 'T0' &&
      Array.isArray(argv) &&
      argv.length === 2 &&
      argv[0] === 'command-code' &&
      argv[1] === 'acp' &&
      Array.isArray(loginArgv) &&
      loginArgv.length === 2 &&
      loginArgv[0] === 'command-code' &&
      loginArgv[1] === 'login' &&
      capabilities?.['streaming'] === true &&
      capabilities?.['resume'] === true &&
      capabilities?.['mcp'] === true &&
      capabilities?.['login'] === true &&
      capabilities?.['effort'] === true &&
      capabilities?.['config'] === true &&
      attention?.['structured'] === true &&
      attention?.['persistence'] === 'none' &&
      attention?.['policyBinding'] === false &&
      attention?.['onNoAnswer'] === 'deny' &&
      obj(attention?.['permission'])?.['detail'] !== undefined &&
      modes?.['ask'] === 'default' &&
      modes?.['accept-edits'] === 'auto-accept' &&
      modes?.['plan'] === 'plan' &&
      modes?.['bypass'] === 'bypass' &&
      modes?.['dont-ask'] === 'dont-ask' &&
      modesSet?.['method'] === 'session/set_mode' &&
      obj(modesSet?.['sampleParams'])?.['modeId'] === 'default' &&
      Array.isArray(list?.['args']) &&
      list['args'].length === 1 &&
      list['args'][0] === '--list-models' &&
      set?.['method'] === 'session/set_config_option' &&
      obj(set?.['sampleParams'])?.['configId'] === 'model' &&
      compact?.['prompt'] === '/compact' &&
      compact?.['holdPromptUsage'] === true &&
      Array.isArray(markers) &&
      markers.length === 2 &&
      markers[0] === 'commandCodeConfigOptionMarker' &&
      markers[1] === 'commandCodePlanMarker' &&
      Array.isArray(markersFor) &&
      markersFor.length === 2 &&
      markersFor[0] === 'createCommandCodeSubagentMarker' &&
      markersFor[1] === 'createCommandCodeTaskMarker' &&
      taskLiveness?.['pidFromUpdate'] === 'commandCodeTaskPid' &&
      Array.isArray(auth?.['allowed']) &&
      auth['allowed'].length === 2 &&
      auth['allowed'][0] === 'api-key' &&
      auth['allowed'][1] === 'oauth-personal' &&
      auth?.['orchestratorConsumerOAuth'] === 'allowed' &&
      auth?.['requiresUnmodifiedBinary'] === true &&
      spec['nativeSessions'] === 'listCommandCodeSessions' &&
      spec['nativeHistory'] === 'readCommandCodeHistory' &&
      spec['listCommands'] === 'listCommandCodeCommands'
    );
  }
  return true;
};

export const launchRulesHold = () => {
  if (!scenario.startsWith('launch_')) return true;
  if (scenario === 'launch_default') {
    const config = launchConfig({});
    return (
      eqList(config.argv, ['command-code', 'acp']) &&
      config.probeBinary === 'command-code' &&
      eqList(config.loginArgv, ['command-code', 'login'])
    );
  }
  if (scenario === 'launch_custom_binary') {
    const config = launchConfig({ binary: '/opt/command-code' });
    return (
      eqList(config.argv, ['/opt/command-code', 'acp']) &&
      config.probeBinary === '/opt/command-code' &&
      eqList(config.loginArgv, ['/opt/command-code', 'login'])
    );
  }
  if (scenario === 'launch_extra_args') {
    const config = launchConfig({ extraArgs: ['--debug', '--trace'] });
    return (
      eqList(config.argv, ['command-code', 'acp', '--debug', '--trace']) &&
      config.probeBinary === 'command-code' &&
      eqList(config.loginArgv, ['command-code', 'login'])
    );
  }
  if (scenario === 'launch_binary_and_extra_args') {
    const config = launchConfig({
      binary: '/opt/command-code',
      extraArgs: ['--profile', 'fast'],
    });
    return (
      eqList(config.argv, ['/opt/command-code', 'acp', '--profile', 'fast']) &&
      config.probeBinary === '/opt/command-code' &&
      eqList(config.loginArgv, ['/opt/command-code', 'login'])
    );
  }
  return true;
};
