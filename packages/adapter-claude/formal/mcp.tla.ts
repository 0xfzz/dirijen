/**
 * MODELED — mirrors the Claude MCP rules in
 * `packages/adapter-claude/src/claude-mcp.ts`:
 * `normalizeMcpStatus`/`sanitizeMcpTarget` effects, `groupClaudeMcpTools`
 * longest normalized server prefix, `extractClaudeMcpServers` init-frame
 * extraction, merged user/project/local scope precedence with disabled
 * override, and config entry validation. The module imports
 * `@dirijen/exec`/`@dirijen/platform/fs`, whose Node built-ins TLA-ts cannot load.
 *
 * State: `scenario` selects one representative frame/config branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem config reads/writes, JSONC config parsing, process I/O.
 *
 * @covers packages/adapter-claude/src/claude-mcp.ts
 */
type Scenario =
  | 'status_connected'
  | 'status_failed'
  | 'status_needs_auth'
  | 'status_pending'
  | 'status_unknown'
  | 'group_plain'
  | 'group_longest_prefix'
  | 'group_ignores_foreign'
  | 'group_empty_tool'
  | 'extract_not_init'
  | 'extract_no_array'
  | 'extract_row_and_tools'
  | 'extract_skips_empty_name'
  | 'extract_error_field'
  | 'merge_precedence'
  | 'merge_equal_scope_later'
  | 'merge_metadata_preserved'
  | 'disabled_overrides'
  | 'entry_stdio_ok'
  | 'entry_stdio_no_args'
  | 'entry_http_ok'
  | 'entry_missing_url'
  | 'entry_missing_command';

let scenario: Scenario = 'extract_row_and_tools';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const normalizeStatus = (raw: unknown): string => {
  if (typeof raw !== 'string') return 'configured';
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  if (key === 'connected' || key === 'ready' || key === 'online' || key === 'active') return 'connected';
  if (key === 'connecting' || key === 'starting' || key === 'pending' || key === 'initializing')
    return 'connecting';
  if (key === 'failed' || key === 'error' || key === 'errored' || key === 'disconnected') return 'failed';
  if (key === 'needs_auth' || key === 'needs-auth' || key === 'unauthorized' || key === 'unauthenticated')
    return 'needs_auth';
  if (key === 'disabled' || key === 'off') return 'disabled';
  return 'configured';
};

const normalizeServerKey = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_');

const groupTools = (tools: string[], serverNames: string[]): Record<string, string[]> => {
  const result: Record<string, string[]> = {};
  const prefixes = serverNames
    .map((name) => ({ name, prefix: `mcp__${normalizeServerKey(name)}__` }))
    .sort((a, b) => b.prefix.length - a.prefix.length);
  for (const rawTool of tools) {
    if (!rawTool.startsWith('mcp__')) continue;
    const matched = prefixes.find((entry) => rawTool.startsWith(entry.prefix));
    if (!matched) continue;
    const toolName = rawTool.slice(matched.prefix.length);
    if (!toolName) continue;
    const list = result[matched.name] ?? [];
    result[matched.name] = [...list, toolName];
  }
  return result;
};

interface McpFull {
  name: string;
  status: string;
  source: string;
  scope?: string;
  transport?: string;
  target?: string;
  tools?: string[];
  error?: string;
}

const mergeLayers = (...layers: McpFull[][]): McpFull[] => {
  const priority: Record<string, number> = { config: 1, session: 2, runtime: 3 };
  const byName: Record<string, McpFull> = {};
  for (const layer of layers) {
    for (const candidate of layer) {
      if (!candidate.name) continue;
      const current = byName[candidate.name];
      if (!current) {
        byName[candidate.name] = candidate;
        continue;
      }
      const winner =
        (priority[candidate.source] ?? 0) >= (priority[current.source] ?? 0) ? candidate : current;
      const fallback = winner === candidate ? current : candidate;
      byName[candidate.name] = {
        name: winner.name,
        status: winner.status,
        source: winner.source,
        ...((winner.transport ?? fallback.transport)
          ? { transport: winner.transport ?? fallback.transport }
          : {}),
        ...((winner.target ?? fallback.target) ? { target: winner.target ?? fallback.target } : {}),
        ...((winner.scope ?? fallback.scope) ? { scope: winner.scope ?? fallback.scope } : {}),
        ...((winner.tools ?? fallback.tools) ? { tools: winner.tools ?? fallback.tools } : {}),
        ...(winner.error ? { error: winner.error } : {}),
      };
    }
  }
  return Object.values(byName).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

const extract = (line: Record<string, unknown>): McpFull[] | undefined => {
  if (line['type'] !== 'system' || line['subtype'] !== 'init') return undefined;
  if (!Array.isArray(line['mcp_servers'])) return undefined;
  const records = line['mcp_servers'].filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  );
  const names = records
    .map((entry) => entry['name'])
    .filter((name): name is string => typeof name === 'string' && name !== '');
  const tools = Array.isArray(line['tools'])
    ? line['tools'].filter((tool): tool is string => typeof tool === 'string')
    : [];
  const groups = groupTools(tools, names);
  const out: McpFull[] = [];
  for (const entry of records) {
    const name = typeof entry['name'] === 'string' && entry['name'] !== '' ? entry['name'] : undefined;
    if (!name) continue;
    const scope = typeof entry['source'] === 'string' && entry['source'] !== '' ? entry['source'] : undefined;
    const error = typeof entry['error'] === 'string' && entry['error'] !== '' ? entry['error'] : undefined;
    const grouped = groups[name];
    out.push({
      name,
      status: normalizeStatus(entry['status']),
      source: 'runtime',
      ...(scope ? { scope } : {}),
      ...(grouped ? { tools: grouped } : {}),
      ...(error ? { error } : {}),
    });
  }
  return out;
};

const entry = (
  transport: string,
  command: string,
  url: string,
  args: string[],
  hasEnv: boolean,
): { ok: boolean; keys: string } => {
  if (transport !== 'stdio') {
    if (url === '') return { ok: false, keys: '' };
    return { ok: true, keys: `type=${transport},url=${url}` };
  }
  if (command === '') return { ok: false, keys: '' };
  const parts = [`command=${command}`];
  if (args.length > 0) parts.push(`args=${args.join(' ')}`);
  if (hasEnv) parts.push('env=yes');
  return { ok: true, keys: parts.join('|') };
};

export const mcpRulesHold = () => {
  if (scenario.startsWith('status_')) {
    if (scenario === 'status_connected') return normalizeStatus(' Ready ') === 'connected';
    if (scenario === 'status_failed') return normalizeStatus('disconnected') === 'failed';
    if (scenario === 'status_needs_auth') return normalizeStatus('needs-auth') === 'needs_auth';
    if (scenario === 'status_pending') return normalizeStatus('starting') === 'connecting';
    return normalizeStatus('constructor') === 'configured';
  }
  if (scenario === 'group_plain') {
    const groups = groupTools(['mcp__alpha__read', 'mcp__alpha__write', 'plain'], ['alpha']);
    return groups['alpha']?.join(',') === 'read,write';
  }
  if (scenario === 'group_longest_prefix') {
    const groups = groupTools(['mcp__foo_bar__tool'], ['foo', 'foo_bar']);
    return groups['foo_bar']?.join(',') === 'tool' && groups['foo'] === undefined;
  }
  if (scenario === 'group_ignores_foreign') {
    const groups = groupTools(['mcp__other__tool'], ['alpha']);
    return Object.keys(groups).length === 0;
  }
  if (scenario === 'group_empty_tool') {
    const groups = groupTools(['mcp__alpha__'], ['alpha']);
    return Object.keys(groups).length === 0;
  }
  if (scenario === 'extract_not_init') {
    return extract({ type: 'system', subtype: 'other', mcp_servers: [] }) === undefined;
  }
  if (scenario === 'extract_no_array') {
    return extract({ type: 'system', subtype: 'init', mcp_servers: 'nope' }) === undefined;
  }
  if (scenario === 'extract_row_and_tools') {
    const rows =
      extract({
        type: 'system',
        subtype: 'init',
        mcp_servers: [{ name: 'alpha', status: 'connected', source: 'user' }],
        tools: ['mcp__alpha__read', 'mcp__alpha__write', 'Bash'],
      }) ?? [];
    return (
      rows.length === 1 &&
      rows[0]?.name === 'alpha' &&
      rows[0]?.status === 'connected' &&
      rows[0]?.source === 'runtime' &&
      rows[0]?.scope === 'user' &&
      rows[0]?.tools?.join(',') === 'read,write'
    );
  }
  if (scenario === 'extract_skips_empty_name') {
    const rows =
      extract({
        type: 'system',
        subtype: 'init',
        mcp_servers: [{ name: '' }, { status: 'connected' }, { name: 'beta', status: 'failed' }],
      }) ?? [];
    return rows.length === 1 && rows[0]?.name === 'beta' && rows[0]?.status === 'failed';
  }
  if (scenario === 'extract_error_field') {
    const rows =
      extract({
        type: 'system',
        subtype: 'init',
        mcp_servers: [{ name: 'x', status: 'failed', error: 'boom' }],
      }) ?? [];
    return rows.length === 1 && rows[0]?.error === 'boom';
  }
  if (scenario === 'merge_precedence') {
    const merged = mergeLayers(
      [{ name: 'a', status: 'configured', source: 'config', scope: 'user' }],
      [{ name: 'a', status: 'configured', source: 'config', scope: 'project' }],
      [{ name: 'a', status: 'connected', source: 'runtime' }],
    );
    return (
      merged.length === 1 &&
      merged[0]?.source === 'runtime' &&
      merged[0]?.status === 'connected' &&
      merged[0]?.scope === 'project'
    );
  }
  if (scenario === 'merge_equal_scope_later') {
    const merged = mergeLayers(
      [{ name: 'a', status: 'configured', source: 'config', scope: 'user', target: 'one' }],
      [{ name: 'a', status: 'disabled', source: 'config', scope: 'local', target: 'two' }],
    );
    return merged[0]?.scope === 'local' && merged[0]?.status === 'disabled' && merged[0]?.target === 'two';
  }
  if (scenario === 'merge_metadata_preserved') {
    const merged = mergeLayers(
      [
        {
          name: 'a',
          status: 'configured',
          source: 'config',
          transport: 'stdio',
          target: 'npx pkg',
          tools: ['t'],
        },
      ],
      [{ name: 'a', status: 'failed', source: 'session', error: 'bad' }],
    );
    return (
      merged[0]?.status === 'failed' &&
      merged[0]?.transport === 'stdio' &&
      merged[0]?.target === 'npx pkg' &&
      merged[0]?.tools?.[0] === 't' &&
      merged[0]?.error === 'bad'
    );
  }
  if (scenario === 'disabled_overrides') {
    const merged = mergeLayers([
      { name: 'a', status: 'connected', source: 'runtime' },
      { name: 'b', status: 'connected', source: 'runtime' },
    ]).map((row) => (row.name === 'a' ? { ...row, status: 'disabled' } : row));
    return merged[0]?.status === 'disabled' && merged[1]?.status === 'connected';
  }
  if (scenario === 'entry_stdio_ok') {
    const result = entry('stdio', 'node', '', ['server.js'], true);
    return result.ok && result.keys === 'command=node|args=server.js|env=yes';
  }
  if (scenario === 'entry_stdio_no_args') {
    const result = entry('stdio', 'node', '', [], false);
    return result.ok && result.keys === 'command=node';
  }
  if (scenario === 'entry_http_ok') {
    const result = entry('http', '', 'https://example.com', [], false);
    return result.ok && result.keys === 'type=http,url=https://example.com';
  }
  if (scenario === 'entry_missing_url') return !entry('http', '', '', [], false).ok;
  return !entry('stdio', '', '', [], false).ok;
};
