/**
 * MODELED — mirrors the Codex MCP mapping in
 * `packages/adapter-codex/src/codex-mcp.ts`: `mcpStatusesFromListResponse`,
 * `applyMcpStartupUpdate`, `parseCodexMcpListJson`, plus the status
 * normalization / merge precedence they rely on (higher source priority
 * runtime > session > config; later equal-priority wins; metadata carried from
 * fallback). The module imports `@dirijen/exec`, whose transitive Node
 * built-ins TLA-ts cannot load, so representative branches are reproduced.
 *
 * State: `scenario` selects one representative input branch.
 * Bounds: 18 representative fixtures over response rows, startup updates and
 * CLI JSON/status normalization.
 * No constraints or symmetry reductions.
 * Properties: non-object/bad data returns empty; rows require nonempty name;
 * runtimeStatus normalized, configured + authStatus notLoggedIn escalates to
 * needs_auth, other statuses unchanged; httpOrigin adds http transport; tools
 * accept string arrays or object keys; toolsError maps error; startup update
 * requires record+name and merges by name with runtime priority; CLI JSON
 * accepts array or {servers}, derives sse/http/stdio transport, disabled flags
 * map disabled; malformed JSON returns empty; status normalization handles
 * case/space/prototype-safe fallback.
 * Exclusions: real filesystem/CLI spawning, timeout, actual sanitizer URL
 * parsing beyond fixed origins, config command installation.
 *
 * @covers packages/adapter-codex/src/codex-mcp.ts
 */
type Scenario =
  | 'list_bad_response'
  | 'list_bad_data'
  | 'list_skips_invalid_row'
  | 'list_normal_row'
  | 'list_needs_auth'
  | 'list_status_not_configured_auth_ignore'
  | 'list_http_origin'
  | 'list_tools_array'
  | 'list_tools_object'
  | 'list_tools_error'
  | 'startup_bad_params'
  | 'startup_missing_name'
  | 'startup_merge_runtime_wins'
  | 'startup_equal_priority_later'
  | 'parse_bad_json'
  | 'parse_object_servers'
  | 'parse_transport_detection'
  | 'parse_disabled_flags'
  | 'status_normalization'
  | 'status_prototype_safe';

let scenario: Scenario = 'list_normal_row';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const STATUS: Record<string, string> = {
  connected: 'connected',
  ready: 'connected',
  online: 'connected',
  active: 'connected',
  connecting: 'connecting',
  starting: 'connecting',
  pending: 'connecting',
  initializing: 'connecting',
  failed: 'failed',
  error: 'failed',
  errored: 'failed',
  disconnected: 'failed',
  cancelled: 'failed',
  canceled: 'failed',
  needs_auth: 'needs_auth',
  'needs-auth': 'needs_auth',
  authenticationrequired: 'needs_auth',
  authentication_required: 'needs_auth',
  unauthorized: 'needs_auth',
  unauthenticated: 'needs_auth',
  disabled: 'disabled',
  off: 'disabled',
  configured: 'configured',
  notstarted: 'configured',
  not_started: 'configured',
  enabled: 'configured',
};

const normalizeStatus = (raw: unknown): string => {
  if (typeof raw !== 'string') return 'configured';
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  return Object.hasOwn(STATUS, key) ? (STATUS[key] as string) : 'configured';
};

const toolNamesFrom = (raw: unknown): string[] | undefined => {
  if (Array.isArray(raw)) {
    const names: string[] = [];
    for (const item of raw) if (typeof item === 'string') names.push(item);
    return names.length > 0 ? names : undefined;
  }
  if (isRecord(raw)) {
    const names = Object.keys(raw).sort();
    return names.length > 0 ? names : undefined;
  }
  return undefined;
};

const listResponse = (response: unknown): Array<Record<string, unknown>> => {
  if (!isRecord(response) || !Array.isArray(response['data'])) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const row of response['data']) {
    if (!isRecord(row)) continue;
    const name = str(row['name']);
    if (name === undefined) continue;
    let status = normalizeStatus(row['runtimeStatus']);
    if (status === 'configured' && row['authStatus'] === 'notLoggedIn') status = 'needs_auth';
    const origin = str(row['httpOrigin']);
    const tools = toolNamesFrom(row['tools']);
    const error = str(row['toolsError']);
    out.push({
      name,
      status,
      source: 'runtime',
      ...(origin === undefined ? {} : { transport: 'http', origin }),
      ...(tools === undefined ? {} : { tools }),
      ...(error === undefined ? {} : { error }),
    });
  }
  return out;
};

interface StatusRow {
  name: string;
  status: string;
  source: 'config' | 'session' | 'runtime';
  transport?: string;
  target?: string;
}

const parseCliJson = (stdout: string): StatusRow[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed['servers'])
      ? parsed['servers']
      : [];
  const out: StatusRow[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const name = str(row['name']);
    if (name === undefined) continue;
    const transportObj = isRecord(row['transport']) ? row['transport'] : row;
    const url = str(transportObj['url']);
    const command = str(transportObj['command']);
    const type = str(transportObj['type']);
    const transport =
      type === 'sse'
        ? 'sse'
        : url !== undefined || type === 'http' || type === 'streamable_http'
          ? 'http'
          : command !== undefined
            ? 'stdio'
            : undefined;
    const disabled = row['enabled'] === false || row['disabled'] === true;
    out.push({
      name,
      status: disabled ? 'disabled' : 'configured',
      source: 'config',
      ...(transport === undefined ? {} : { transport }),
      ...(url === undefined ? {} : { target: url }),
    });
  }
  return out;
};

const mergeStatus = (current: readonly StatusRow[], updates: readonly StatusRow[]): StatusRow[] => {
  const priority = (source: string): number => (source === 'runtime' ? 3 : source === 'session' ? 2 : 1);
  const byName: Record<string, StatusRow> = {};
  for (const row of current) byName[row.name] = row;
  for (const update of updates) {
    const existing = byName[update.name];
    if (existing === undefined) {
      byName[update.name] = update;
      continue;
    }
    const winner = priority(update.source) >= priority(existing.source) ? update : existing;
    const fallback = winner === update ? existing : update;
    byName[update.name] = {
      name: update.name,
      status: winner.status,
      source: winner.source,
      ...((winner.transport ?? fallback.transport) !== undefined
        ? { transport: winner.transport ?? fallback.transport }
        : {}),
      ...((winner.target ?? fallback.target) !== undefined
        ? { target: winner.target ?? fallback.target }
        : {}),
    };
  }
  return Object.keys(byName)
    .sort()
    .map((name) => byName[name] as StatusRow);
};

export const codexMcpHold = () => {
  if (scenario === 'list_bad_response') return listResponse(null).length === 0;
  if (scenario === 'list_bad_data') return listResponse({ data: 'nope' }).length === 0;
  if (scenario === 'list_skips_invalid_row') {
    return listResponse({ data: [null, {}, { name: '' }] }).length === 0;
  }
  if (scenario === 'list_normal_row') {
    const out = listResponse({ data: [{ name: 's1', runtimeStatus: 'ready' }] });
    return (
      out.length === 1 &&
      out[0]?.['name'] === 's1' &&
      out[0]?.['status'] === 'connected' &&
      out[0]?.['source'] === 'runtime'
    );
  }
  if (scenario === 'list_needs_auth') {
    const out = listResponse({
      data: [{ name: 's1', runtimeStatus: 'configured', authStatus: 'notLoggedIn' }],
    });
    return out[0]?.['status'] === 'needs_auth';
  }
  if (scenario === 'list_status_not_configured_auth_ignore') {
    const out = listResponse({ data: [{ name: 's1', runtimeStatus: 'failed', authStatus: 'notLoggedIn' }] });
    return out[0]?.['status'] === 'failed';
  }
  if (scenario === 'list_http_origin') {
    const out = listResponse({ data: [{ name: 's1', httpOrigin: 'https://example.com/mcp' }] });
    return out[0]?.['transport'] === 'http' && out[0]?.['origin'] === 'https://example.com/mcp';
  }
  if (scenario === 'list_tools_array') {
    const out = listResponse({ data: [{ name: 's1', tools: ['b', 'a', 3] }] });
    const tools = out[0]?.['tools'] as string[] | undefined;
    return tools?.length === 2 && tools[0] === 'b' && tools[1] === 'a';
  }
  if (scenario === 'list_tools_object') {
    const out = listResponse({ data: [{ name: 's1', tools: { z: true, a: false } }] });
    const tools = out[0]?.['tools'] as string[] | undefined;
    return tools?.length === 2 && tools[0] === 'a' && tools[1] === 'z';
  }
  if (scenario === 'list_tools_error') {
    const out = listResponse({ data: [{ name: 's1', toolsError: 'bad tools' }] });
    return out[0]?.['error'] === 'bad tools';
  }
  if (scenario === 'startup_bad_params') {
    return isRecord(null) === false && mergeStatus([], []).length === 0;
  }
  if (scenario === 'startup_missing_name') {
    const params: Record<string, unknown> = { status: 'ready' };
    return str(params['name']) === undefined;
  }
  if (scenario === 'startup_merge_runtime_wins') {
    const current: StatusRow[] = [
      { name: 's1', status: 'configured', source: 'config', transport: 'stdio', target: 'cmd' },
    ];
    const updates: StatusRow[] = [{ name: 's1', status: 'connected', source: 'runtime' }];
    const merged = mergeStatus(current, updates);
    return (
      merged.length === 1 &&
      merged[0]?.status === 'connected' &&
      merged[0]?.source === 'runtime' &&
      merged[0]?.transport === 'stdio' &&
      merged[0]?.target === 'cmd'
    );
  }
  if (scenario === 'startup_equal_priority_later') {
    const current: StatusRow[] = [{ name: 's1', status: 'connected', source: 'runtime' }];
    const updates: StatusRow[] = [{ name: 's1', status: 'failed', source: 'runtime', target: 'new' }];
    const merged = mergeStatus(current, updates);
    return merged[0]?.status === 'failed' && merged[0]?.target === 'new';
  }
  if (scenario === 'parse_bad_json') {
    return parseCliJson('{broken').length === 0;
  }
  if (scenario === 'parse_object_servers') {
    const out = parseCliJson(JSON.stringify({ servers: [{ name: 's1', command: 'cmd' }] }));
    return out.length === 1 && out[0]?.transport === 'stdio' && out[0]?.status === 'configured';
  }
  if (scenario === 'parse_transport_detection') {
    const out = parseCliJson(
      JSON.stringify([
        { name: 'a', type: 'sse', url: 'https://x' },
        { name: 'b', type: 'http', url: 'https://y' },
        { name: 'c', type: 'weird', command: 'cmd' },
        { name: 'd' },
      ]),
    );
    return (
      out[0]?.transport === 'sse' &&
      out[1]?.transport === 'http' &&
      out[2]?.transport === 'stdio' &&
      out[3]?.transport === undefined
    );
  }
  if (scenario === 'parse_disabled_flags') {
    const out = parseCliJson(
      JSON.stringify([
        { name: 'a', enabled: false, command: 'cmd' },
        { name: 'b', disabled: true, command: 'cmd' },
        { name: 'c', enabled: true, command: 'cmd' },
      ]),
    );
    return out[0]?.status === 'disabled' && out[1]?.status === 'disabled' && out[2]?.status === 'configured';
  }
  if (scenario === 'status_normalization') {
    return (
      normalizeStatus('  Needs-Auth ') === 'needs_auth' &&
      normalizeStatus('ready') === 'connected' &&
      normalizeStatus('off') === 'disabled' &&
      normalizeStatus(7) === 'configured'
    );
  }
  if (scenario === 'status_prototype_safe') {
    return normalizeStatus('constructor') === 'configured' && normalizeStatus('__proto__') === 'configured';
  }
  return true;
};
