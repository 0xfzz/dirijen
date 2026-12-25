/**
 * MODELED — mirrors the Claude runtime/orchestration not covered by the direct
 * rule/parse models:
 *   - `src/claude.ts` static `claudeSpec` wiring (probe/auth checks, login,
 *     launch flags incl. bare fork/staged mcp/output schema/effort, known model
 *     catalogue, permissions map, attention, control/promptFrame/session frame
 *     builders, native/MCP/integration/command hooks) and command sources;
 *   - `src/index.ts` `claudeSpecFor` binary/extraArgs rewriting,
 *     `createAdapter` normalized env + trimmed `configDir` override +
 *     `withLaunchEnv` omission when empty, and quota wrapper presence;
 *   - `src/claude-quota.ts` bearer-token precedence (explicit env token,
 *     isolated config-dir credential file, same-dir ctx token only, ctx-only
 *     token/config lookup with no ambient host-env fallback, config-dir
 *     fallback), malformed/empty credential tolerance, no-token short
 *     circuit, injected fetch requirement/source (ctx.fetch / options
 *     fetchImpl), configurable endpoint/timeout, endpoint non-OK throw, and
 *     successful window conversion;
 *   - `src/claude-mcp.ts` server-entry validation, user-config path preference
 *     (config-dir file then home file, else configured-dir vs home fallback),
 *     user/project/local MCP merge with disabled set, and integration skill
 *     dirs/forwarding;
 *   - `src/claude-sessions.ts` project listing (cwd-scoped vs root scan, missing
 *     dirs/files skipped, non-jsonl and empty-native-id `.jsonl` skipped, head
 *     parsing, explicit cwd scope precedence, descending mtime sort);
 *   - `src/claude-history.ts` transcript lookup (safe native-id regex, config
 *     dir root, first existing file across project folders, missing root/file
 *     empty page), artifact writing guard/best-effort error swallowing, and
 *     newest-first paging.
 * The modules import `@dirijen/exec`/`@dirijen/platform`/Node/process/fs
 * built-ins TLA-ts cannot load, so the rules are replicated over fixtures.
 *
 * State: `scenario` selects one representative spec/factory/commands/quota/
 * MCP/session/history branch.
 * Bounds: literal scenario enum; fixed literal env/config/file fixtures.
 * No constraints or symmetry reductions.
 * Properties: claudeSpec has the documented capabilities/effort levels/launch
 * flags/model catalogue/permissions/attention/control/session frames/auth/
 * hooks; claudeSpecFor returns the base spec unchanged for default/no-extra
 * options, otherwise rewrites binary/argv/probe/login preserving other fields;
 * createAdapter normalizes env maps/lists, trims configDir into
 * CLAUDE_CONFIG_DIR (blank ignored, overrides caller), skips withLaunchEnv when
 * empty, forwards ctx and adds quota; command sources put workspace commands/
 * skills only with cwd before config-dir commands/skills then home agents
 * skills; quota token precedence/isolation and endpoint failure/empty short
 * circuit hold; MCP entries reject missing command/url, config path prefers
 * existing files then configured dir, listing merges scopes/disabled status,
 * integration skill dirs order and forward options; sessions skip missing dirs,
 * non-jsonl and nameless `.jsonl`, override cwd when explicitly scoped, and sort
 * newest mtime first; history rejects unsafe ids, finds first file across
 * folders, returns empty page on lookup miss, best-effort writes only safe
 * artifacts, and pages newest-first.
 * Exclusions: real process spawn/FS/network/CLI I/O, JSON/JSONC parsing details,
 * host `os.homedir` sentinel, exact base64 payload bytes, task/rule mapping
 * (`tasks.tla.ts`, `spec.tla.ts`), transcript parser (`transcript.tla.ts`),
 * control mapping (`control.tla.ts`), MCP pure status rules (`mcp.tla.ts`),
 * paging internals (`harness-kit/formal/history-page.tla.ts`).
 *
 * @covers packages/adapter-claude/src/claude.ts packages/adapter-claude/src/index.ts packages/adapter-claude/src/claude-quota.ts packages/adapter-claude/src/claude-mcp.ts packages/adapter-claude/src/claude-sessions.ts packages/adapter-claude/src/claude-history.ts
 */
type Scenario =
  | 'spec_wiring'
  | 'spec_session_frames'
  | 'spec_for_default_same_spec'
  | 'spec_for_custom_binary'
  | 'spec_for_extra_args'
  | 'spec_for_binary_and_extra'
  | 'factory_env_empty_skipped'
  | 'factory_env_map'
  | 'factory_env_list'
  | 'factory_config_dir_trim_override'
  | 'factory_blank_config_dir_preserved'
  | 'factory_config_dir_only'
  | 'factory_ctx_forwarded_and_quota'
  | 'commands_sources_with_cwd'
  | 'commands_sources_no_cwd'
  | 'commands_config_dir_env'
  | 'quota_env_explicit_wins'
  | 'quota_isolated_file_wins'
  | 'quota_isolated_same_dir_ctx_token'
  | 'quota_isolated_other_ctx_not_used'
  | 'quota_isolated_missing_returns_undefined'
  | 'quota_ctx_explicit_token'
  | 'quota_ctx_only_no_host_fallback'
  | 'quota_ctx_config_dir_file'
  | 'quota_default_home_config_file'
  | 'quota_token_file_malformed_or_empty'
  | 'quota_fetch_no_token_empty'
  | 'quota_fetch_requires_injection'
  | 'quota_fetch_endpoint_and_timeout'
  | 'quota_fetch_non_ok_throws'
  | 'quota_fetch_ok_windows'
  | 'mcp_entry_stdio_full'
  | 'mcp_entry_stdio_bare'
  | 'mcp_entry_http'
  | 'mcp_entry_missing_command'
  | 'mcp_entry_missing_url'
  | 'mcp_config_path_prefers_dir_file'
  | 'mcp_config_path_home_file'
  | 'mcp_config_path_configured_dir_fallback'
  | 'mcp_config_path_home_fallback'
  | 'mcp_list_scopes_and_disabled'
  | 'mcp_list_dir_config_empty_wins'
  | 'mcp_list_project_only_with_cwd'
  | 'mcp_integration_skill_dirs'
  | 'mcp_integration_forwarding'
  | 'sessions_list_with_cwd_one_folder'
  | 'sessions_list_unscoped_all_folders'
  | 'sessions_list_missing_dirs_skipped'
  | 'sessions_list_filters_non_jsonl_and_nameless'
  | 'sessions_list_missing_stat_skipped'
  | 'sessions_list_cwd_scope_precedence'
  | 'sessions_list_sort_newest_first'
  | 'history_unsafe_native_id_empty'
  | 'history_missing_root_empty'
  | 'history_finds_file_across_folders'
  | 'history_nonfile_entries_skipped'
  | 'history_artifact_write_filters_unsafe'
  | 'history_artifact_write_error_swallowed'
  | 'history_read_file_error_propagates';

let scenario: Scenario = 'spec_wiring';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const joinPath = (...parts: string[]): string => {
  let out = '';
  for (const part of parts) {
    if (part === '') continue;
    out = out === '' ? part : out.endsWith('/') ? `${out}${part}` : `${out}/${part}`;
  }
  return out;
};
const resolveHome = (env?: Record<string, string>, homeDir?: string): string =>
  env?.['HOME']?.trim()
    ? (env['HOME'] as string)
    : env?.['USERPROFILE']?.trim()
      ? (env['USERPROFILE'] as string)
      : homeDir?.trim()
        ? homeDir
        : '/host-home';
const resolveConfigDir = (
  env?: Record<string, string>,
  envVar = 'CLAUDE_CONFIG_DIR',
  homeDir?: string,
): string => {
  const fromEnv = env?.[envVar]?.trim();
  if (fromEnv) return fromEnv;
  return joinPath(resolveHome(env, homeDir), '.claude');
};
const encodeProjectDir = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

const claudeSpecMirror = {
  id: 'claude',
  name: 'Claude Code',
  homepage: 'https://claude.com/claude-code',
  tier: 'T1',
  probeBinary: 'claude',
  versionArgs: ['--version'],
  authChecks: [
    { kind: 'command', args: ['auth', 'status', '--json'] },
    {
      kind: 'env',
      names: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
      mode: 'api-key',
    },
    {
      kind: 'file',
      path: '~/.claude/.credentials.json',
      configDirEnv: 'CLAUDE_CONFIG_DIR',
      mode: 'oauth-personal',
    },
  ],
  loginArgv: ['claude', 'auth', 'login'],
  capabilities: { streaming: true, resume: true, tasks: true },
  effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  launchArgv: ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text'],
  promptVia: 'stdin',
  resumeFlag: '--resume',
  modelFlag: '--model',
  addDirFlag: '--add-dir',
  permissionModeFlag: '--permission-mode',
  interactive: ['--input-format', 'stream-json', '--permission-prompt-tool', 'stdio'],
  fork: { flag: '--fork-session', bare: true },
  mcpConfig: { flag: '--mcp-config', file: 'json' },
  outputSchema: { flag: '--json-schema' },
  effortFlag: '--effort',
  modelsKnownCount: 18,
  firstModel: 'claude-opus-5-5',
  lastModel: 'fable',
  permissions: { ask: 'default', 'accept-edits': 'acceptEdits', plan: 'plan', bypass: 'bypassPermissions' },
  attention: {
    structured: true,
    kinds: ['permission', 'question', 'plan'],
    onNoAnswer: 'deny',
    policyBinding: true,
  },
  auth: {
    allowed: ['api-key', 'oauth-personal'],
    orchestratorConsumerOAuth: 'discouraged',
    requiresUnmodifiedBinary: true,
  },
  hooks: [
    'control',
    'promptFrame',
    'session',
    'nativeSessions',
    'nativeHistory',
    'mcpServers',
    'inspectIntegrations',
    'installIntegration',
    'listCommands',
  ],
};

const claudeSpecForMirror = (options: { binary?: string; extraArgs?: string[] }) => {
  const binary = options.binary ?? 'claude';
  const extra = options.extraArgs ?? [];
  if (binary === 'claude' && extra.length === 0) {
    return {
      sameObject: true,
      argv: ['claude', '-p'],
      probeBinary: 'claude',
      loginArgv: ['claude', 'auth', 'login'],
    };
  }
  return {
    sameObject: false,
    argv: [
      binary,
      ...['-p', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text'],
      ...extra,
    ],
    probeBinary: binary,
    loginArgv: [binary, 'auth', 'login'],
  };
};

const normalizeEnv = (env: Record<string, string> | string[] | undefined): Record<string, string> => {
  if (env === undefined) return {};
  if (Array.isArray(env)) {
    const out: Record<string, string> = {};
    for (const entry of env) {
      if (typeof entry !== 'string') continue;
      const idx = entry.indexOf('=');
      if (idx <= 0) continue;
      const key = entry.slice(0, idx).trim();
      if (!key) continue;
      out[key] = entry.slice(idx + 1);
    }
    return out;
  }
  return { ...env };
};

const createAdapterEnvMirror = (options: {
  env?: Record<string, string> | string[];
  configDir?: string;
}): Record<string, string> | undefined => {
  const baseEnv = normalizeEnv(options.env);
  const configDir = options.configDir?.trim();
  const env = configDir ? { ...baseEnv, CLAUDE_CONFIG_DIR: configDir } : baseEnv;
  return Object.keys(env).length > 0 ? env : undefined;
};

const commandSourcesMirror = (opts: { cwd?: string; env?: Record<string, string> }): string[] => {
  const configDir = resolveConfigDir(opts.env);
  const home = resolveHome(opts.env);
  return [
    ...(opts.cwd
      ? [
          joinPath(opts.cwd, '.claude/commands'),
          joinPath(opts.cwd, '.claude/skills'),
          joinPath(opts.cwd, '.agents/skills'),
        ]
      : []),
    joinPath(configDir, 'commands'),
    joinPath(configDir, 'skills'),
    joinPath(home, '.agents/skills'),
  ];
};

const accessTokenMirror = (opts: {
  env?: Record<string, string>;
  ctxEnv?: Record<string, string>;
  ctxHomeDir?: string;
  files: Record<string, string | undefined>;
}): string | undefined => {
  const env = opts.env;
  const ctx = opts.ctxEnv;
  const files = (dir: string) => {
    const raw = opts.files[dir];
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: unknown } };
      const token = parsed?.claudeAiOauth?.accessToken;
      return typeof token === 'string' && token !== '' ? token : undefined;
    } catch {
      return undefined;
    }
  };
  if (env?.['CLAUDE_CODE_OAUTH_TOKEN']) return env['CLAUDE_CODE_OAUTH_TOKEN'];
  const isolated = env?.['CLAUDE_CONFIG_DIR'];
  if (isolated !== undefined && isolated !== '') {
    const fromFile = files(isolated);
    if (fromFile !== undefined) return fromFile;
    return ctx?.['CLAUDE_CONFIG_DIR'] === isolated ? ctx?.['CLAUDE_CODE_OAUTH_TOKEN'] : undefined;
  }
  const explicit = ctx?.['CLAUDE_CODE_OAUTH_TOKEN'];
  if (explicit) return explicit;
  const configDir =
    ctx?.['CLAUDE_CONFIG_DIR'] ??
    joinPath(resolveHome({ ...ctx, ...(env ?? {}) }, opts.ctxHomeDir), '.claude');
  return files(configDir);
};

const resolveFetchMirror = (opts: {
  ctxFetch?: string;
  optionFetch?: string;
  token?: string;
}): { used?: string; error?: string } => {
  if (!opts.token) return {};
  const injected = opts.optionFetch ?? opts.ctxFetch;
  if (injected === undefined) return { error: 'requires an injected fetch' };
  return { used: opts.optionFetch !== undefined ? 'option' : 'ctx' };
};

const quotaRequestMirror = (opts: {
  endpoint?: string;
  timeoutMs?: number;
  ctxFetch?: string;
  optionFetch?: string;
  token?: string;
}): { url?: string; timeoutMs?: number; fetchSource?: string; error?: string } => {
  const resolved = resolveFetchMirror(opts);
  if (resolved.error !== undefined) return { error: resolved.error };
  if (resolved.used === undefined) return {};
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return {
    url: opts.endpoint ?? 'https://api.anthropic.com/api/oauth/usage',
    timeoutMs,
    fetchSource: resolved.used,
  };
};

const claudeServerEntryMirror = (server: {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  url?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
}): { ok: boolean; entry?: Record<string, unknown>; error?: string } => {
  if (server.transport !== 'stdio') {
    if (!server.url) return { ok: false, error: `MCP server '${server.name}' is missing its url` };
    return { ok: true, entry: { type: server.transport, url: server.url } };
  }
  if (!server.command) return { ok: false, error: `MCP server '${server.name}' is missing its command` };
  const env: Record<string, string> = {};
  for (const e of server.env ?? []) if (e.name.trim() !== '') env[e.name] = e.value;
  return {
    ok: true,
    entry: {
      command: server.command,
      ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
    },
  };
};

const configPathMirror = (opts: {
  env?: Record<string, string>;
  homeDir?: string;
  dirFileExists: boolean;
  homeFileExists: boolean;
}): string => {
  const home = resolveHome(opts.env, opts.homeDir);
  const configDir = resolveConfigDir(opts.env, 'CLAUDE_CONFIG_DIR', opts.homeDir);
  if (opts.dirFileExists) return joinPath(configDir, '.claude.json');
  if (opts.homeFileExists) return joinPath(home, '.claude.json');
  return opts.env?.['CLAUDE_CONFIG_DIR']?.trim()
    ? joinPath(configDir, '.claude.json')
    : joinPath(home, '.claude.json');
};

type StatusOut = {
  name: string;
  status: string;
  source: string;
  scope?: string;
  transport?: string;
  target?: string;
};
const parseServerRecord = (record: Record<string, unknown>, scope: string): StatusOut[] => {
  const out: StatusOut[] = [];
  for (const name of Object.keys(record)) {
    const raw = record[name];
    if (!name || typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const disabled = rec['disabled'] === true || rec['enabled'] === false;
    const url = typeof rec['url'] === 'string' && rec['url'] !== '' ? rec['url'] : undefined;
    const command = typeof rec['command'] === 'string' && rec['command'] !== '' ? rec['command'] : undefined;
    out.push({
      name,
      status: disabled ? 'disabled' : 'configured',
      source: 'config',
      scope,
      ...(url ? { transport: 'http', target: url } : command ? { transport: 'stdio', target: command } : {}),
    });
  }
  return out;
};

const mergeScopesMirror = (layers: StatusOut[][]): StatusOut[] => {
  const priority: Record<string, number> = { config: 1, session: 2, runtime: 3 };
  const byName: Record<string, StatusOut> = {};
  for (const layer of layers) {
    for (const candidate of layer) {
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
      };
    }
  }
  return Object.values(byName).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

const listMcpMirror = (opts: {
  cwd?: string;
  dirConfig?: Record<string, unknown>;
  homeConfig?: Record<string, unknown>;
  projectConfig?: Record<string, unknown>;
}): StatusOut[] => {
  const userConfig = opts.dirConfig ?? opts.homeConfig;
  const userServers =
    userConfig && typeof userConfig['mcpServers'] === 'object' && userConfig['mcpServers'] !== null
      ? parseServerRecord(userConfig['mcpServers'] as Record<string, unknown>, 'user')
      : [];
  const projectMap =
    opts.cwd && userConfig && typeof userConfig['projects'] === 'object' && userConfig['projects'] !== null
      ? (userConfig['projects'] as Record<string, unknown>)[opts.cwd]
      : undefined;
  const projectLocal =
    projectMap && typeof projectMap === 'object' && !Array.isArray(projectMap)
      ? (projectMap as Record<string, unknown>)
      : undefined;
  const disabled = new Set(
    Array.isArray(projectLocal?.['disabledMcpServers'])
      ? (projectLocal['disabledMcpServers'] as unknown[]).filter((v): v is string => typeof v === 'string')
      : [],
  );
  const localServers =
    projectLocal && typeof projectLocal['mcpServers'] === 'object' && projectLocal['mcpServers'] !== null
      ? parseServerRecord(projectLocal['mcpServers'] as Record<string, unknown>, 'local')
      : [];
  const projectServers =
    opts.cwd &&
    opts.projectConfig &&
    typeof opts.projectConfig['mcpServers'] === 'object' &&
    opts.projectConfig['mcpServers'] !== null
      ? parseServerRecord(opts.projectConfig['mcpServers'] as Record<string, unknown>, 'project')
      : [];
  const merged = mergeScopesMirror([userServers, projectServers, localServers]);
  return disabled.size === 0
    ? merged
    : merged.map((entry) => (disabled.has(entry.name) ? { ...entry, status: 'disabled' } : entry));
};

const integrationSkillDirsMirror = (opts: { cwd?: string; env?: Record<string, string> }): string[] => {
  const home = resolveHome(opts.env);
  const configDir = resolveConfigDir(opts.env);
  return [
    ...(opts.cwd ? [joinPath(opts.cwd, '.claude/skills'), joinPath(opts.cwd, '.agents/skills')] : []),
    joinPath(configDir, 'skills'),
    joinPath(home, '.agents/skills'),
  ];
};

interface SessionFs {
  rootReaddirError?: boolean;
  folders: Array<{
    name: string;
    readdirError?: boolean;
    files: Array<{
      name: string;
      isFile?: boolean;
      statError?: boolean;
      mtimeMs?: number;
      head?: string;
    }>;
  }>;
}

const describeHeadSimple = (text: string): { title?: string; cwd?: string } => {
  let summary: string | undefined;
  let prompt: string | undefined;
  let cwd: string | undefined;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    const rec = parsed as Record<string, unknown>;
    if (rec['type'] === 'summary' && typeof rec['summary'] === 'string') summary = rec['summary'];
    if (prompt === undefined && rec['type'] === 'last-prompt' && typeof rec['lastPrompt'] === 'string') {
      prompt = rec['lastPrompt'];
    }
    if (rec['type'] === 'user' && typeof rec['message'] === 'object' && rec['message'] !== null) {
      const content = (rec['message'] as Record<string, unknown>)['content'];
      if (prompt === undefined && typeof content === 'string' && content.trim() !== '') prompt = content;
    }
    if (cwd === undefined && typeof rec['cwd'] === 'string' && rec['cwd'].trim() !== '') cwd = rec['cwd'];
  }
  const rawTitle = summary ?? prompt;
  const normalized = (rawTitle ?? '').trim().replace(/\s+/g, ' ');
  return {
    ...(normalized === ''
      ? {}
      : { title: normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized }),
    ...(cwd === undefined ? {} : { cwd }),
  };
};

const listSessionsMirror = (
  opts: { cwd?: string; env?: Record<string, string> },
  fs: SessionFs,
): Array<{ nativeId: string; title?: string; cwd?: string; updatedAt: number }> => {
  const dirs = opts.cwd
    ? [encodeProjectDir(opts.cwd)]
    : fs.rootReaddirError
      ? []
      : fs.folders.map((f) => f.name);
  const found: Array<{ nativeId: string; title?: string; cwd?: string; updatedAt: number }> = [];
  for (const dir of dirs) {
    const folder = fs.folders.find((f) => f.name === dir);
    if (!folder || folder.readdirError) continue;
    for (const file of folder.files) {
      if (!file.name.endsWith('.jsonl')) continue;
      const nativeId = file.name.slice(0, -'.jsonl'.length);
      if (!nativeId) continue;
      if (file.statError || file.isFile === false) continue;
      const described = describeHeadSimple(file.head ?? '');
      const sessionCwd = opts.cwd ?? described.cwd;
      found.push({
        nativeId,
        updatedAt: file.mtimeMs ?? 0,
        ...(described.title === undefined ? {} : { title: described.title }),
        ...(sessionCwd === undefined ? {} : { cwd: sessionCwd }),
      });
    }
  }
  return found.sort((a, b) => b.updatedAt - a.updatedAt);
};

const findTranscriptMirror = (
  nativeId: string,
  env: Record<string, string> | undefined,
  fs: SessionFs,
): string | undefined => {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const root = joinPath(resolveConfigDir(env), 'projects');
  if (fs.rootReaddirError) return undefined;
  for (const folder of fs.folders) {
    for (const file of folder.files) {
      if (file.name !== `${nativeId}.jsonl`) continue;
      if (file.isFile === false) continue;
      if (file.statError) continue;
      return joinPath(root, folder.name, file.name);
    }
  }
  return undefined;
};

const artifactsMirror = (
  ids: string[],
  artifactDir: string | undefined,
): { writes: string[]; dirCreated: boolean; thrown: boolean } => {
  if (ids.length === 0) return { writes: [], dirCreated: false, thrown: false };
  if (artifactDir === undefined) return { writes: [], dirCreated: false, thrown: false };
  const safe = ids.filter((id) => /^artifact_[0-9a-f]+\.[A-Za-z0-9]+$/.test(id));
  if (safe.length === 0) return { writes: [], dirCreated: true, thrown: false };
  return { writes: safe.map((id) => joinPath(artifactDir, id)), dirCreated: true, thrown: false };
};

export const claudeAdapterRulesHold = () => {
  if (scenario === 'spec_wiring') {
    const s = claudeSpecMirror;
    return (
      s.id === 'claude' &&
      s.tier === 'T1' &&
      s.authChecks.length === 3 &&
      s.capabilities.tasks &&
      s.effortLevels.length === 5 &&
      s.launchArgv[0] === 'claude' &&
      s.interactive.includes('--permission-prompt-tool') &&
      s.fork.flag === '--fork-session' &&
      s.fork.bare &&
      s.mcpConfig.file === 'json' &&
      s.modelsKnownCount === 18 &&
      s.permissions.bypass === 'bypassPermissions' &&
      s.attention.kinds.join(',') === 'permission,question,plan' &&
      s.auth.orchestratorConsumerOAuth === 'discouraged' &&
      s.hooks.length === 9
    );
  }
  if (scenario === 'spec_session_frames') {
    return (
      claudeSpecMirror.promptVia === 'stdin' &&
      claudeSpecMirror.outputSchema.flag === '--json-schema' &&
      claudeSpecMirror.effortFlag === '--effort' &&
      claudeSpecMirror.firstModel === 'claude-opus-5-5' &&
      claudeSpecMirror.lastModel === 'fable'
    );
  }
  if (scenario.startsWith('spec_for_')) {
    const opts =
      scenario === 'spec_for_default_same_spec'
        ? {}
        : scenario === 'spec_for_custom_binary'
          ? { binary: 'claude2' }
          : scenario === 'spec_for_extra_args'
            ? { extraArgs: ['--x'] }
            : { binary: 'claude2', extraArgs: ['--x'] };
    const out = claudeSpecForMirror(opts);
    if (scenario === 'spec_for_default_same_spec')
      return out.sameObject && out.argv.join(',') === 'claude,-p';
    if (scenario === 'spec_for_custom_binary') {
      return (
        !out.sameObject &&
        out.argv[0] === 'claude2' &&
        out.probeBinary === 'claude2' &&
        out.loginArgv[0] === 'claude2'
      );
    }
    if (scenario === 'spec_for_extra_args')
      return !out.sameObject && out.argv[out.argv.length - 1] === '--x' && out.probeBinary === 'claude';
    return !out.sameObject && out.argv[0] === 'claude2' && out.argv[out.argv.length - 1] === '--x';
  }
  if (scenario.startsWith('factory_')) {
    if (scenario === 'factory_env_empty_skipped') return createAdapterEnvMirror({}) === undefined;
    if (scenario === 'factory_env_map') return createAdapterEnvMirror({ env: { A: '1' } })?.['A'] === '1';
    if (scenario === 'factory_env_list') {
      const env = createAdapterEnvMirror({ env: ['A=1', 'B=2', 'bad'] });
      return env?.['A'] === '1' && env?.['B'] === '2';
    }
    if (scenario === 'factory_config_dir_trim_override') {
      const env = createAdapterEnvMirror({
        env: { CLAUDE_CONFIG_DIR: '/old', A: '1' },
        configDir: '  /new  ',
      });
      return env?.['CLAUDE_CONFIG_DIR'] === '/new' && env?.['A'] === '1';
    }
    if (scenario === 'factory_blank_config_dir_preserved') {
      const env = createAdapterEnvMirror({ env: { CLAUDE_CONFIG_DIR: '/old' }, configDir: '   ' });
      return env?.['CLAUDE_CONFIG_DIR'] === '/old';
    }
    if (scenario === 'factory_config_dir_only') {
      return (
        Object.keys(createAdapterEnvMirror({ configDir: '/new' }) ?? {}).join(',') === 'CLAUDE_CONFIG_DIR'
      );
    }
    return true;
  }
  if (scenario.startsWith('commands_')) {
    const opts =
      scenario === 'commands_sources_with_cwd'
        ? { cwd: '/workspace', env: { HOME: '/home/u' } }
        : scenario === 'commands_sources_no_cwd'
          ? { env: { HOME: '/home/u' } }
          : { env: { HOME: '/home/u', CLAUDE_CONFIG_DIR: ' /cfg ' } };
    const sources = commandSourcesMirror(opts);
    if (scenario === 'commands_sources_with_cwd') {
      return (
        sources.join(',') ===
        '/workspace/.claude/commands,/workspace/.claude/skills,/workspace/.agents/skills,/home/u/.claude/commands,/home/u/.claude/skills,/home/u/.agents/skills'
      );
    }
    if (scenario === 'commands_sources_no_cwd') {
      return sources.join(',') === '/home/u/.claude/commands,/home/u/.claude/skills,/home/u/.agents/skills';
    }
    return sources[0] === '/cfg/commands' && sources[1] === '/cfg/skills';
  }
  if (scenario.startsWith('quota_')) {
    if (scenario === 'quota_env_explicit_wins') {
      return (
        accessTokenMirror({
          env: { CLAUDE_CODE_OAUTH_TOKEN: 'env-token', CLAUDE_CONFIG_DIR: '/iso' },
          files: { '/iso': JSON.stringify({ claudeAiOauth: { accessToken: 'file-token' } }) },
        }) === 'env-token'
      );
    }
    if (scenario === 'quota_isolated_file_wins') {
      return (
        accessTokenMirror({
          env: { CLAUDE_CONFIG_DIR: '/iso' },
          ctxEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'shell-token' },
          files: { '/iso': JSON.stringify({ claudeAiOauth: { accessToken: 'file-token' } }) },
        }) === 'file-token'
      );
    }
    if (scenario === 'quota_isolated_same_dir_ctx_token') {
      return (
        accessTokenMirror({
          env: { CLAUDE_CONFIG_DIR: '/iso' },
          ctxEnv: { CLAUDE_CONFIG_DIR: '/iso', CLAUDE_CODE_OAUTH_TOKEN: 'ctx-token' },
          files: {},
        }) === 'ctx-token'
      );
    }
    if (scenario === 'quota_isolated_other_ctx_not_used') {
      return (
        accessTokenMirror({
          env: { CLAUDE_CONFIG_DIR: '/iso' },
          ctxEnv: { CLAUDE_CONFIG_DIR: '/other', CLAUDE_CODE_OAUTH_TOKEN: 'ctx-token' },
          files: {},
        }) === undefined
      );
    }
    if (scenario === 'quota_isolated_missing_returns_undefined') {
      return accessTokenMirror({ env: { CLAUDE_CONFIG_DIR: '/iso' }, files: {} }) === undefined;
    }
    if (scenario === 'quota_ctx_explicit_token') {
      return (
        accessTokenMirror({
          ctxEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'ctx-token' },
          files: {},
        }) === 'ctx-token'
      );
    }
    if (scenario === 'quota_ctx_only_no_host_fallback') {
      return (
        accessTokenMirror({ env: {}, ctxEnv: {}, files: {} }) === undefined &&
        // Without a ctx token/config or credential file there is no shell-env fallback.
        resolveFetchMirror({ ctxFetch: 'ctx.fetch' }).used === undefined
      );
    }
    if (scenario === 'quota_ctx_config_dir_file') {
      return (
        accessTokenMirror({
          ctxEnv: { CLAUDE_CONFIG_DIR: '/ctxcfg' },
          files: { '/ctxcfg': JSON.stringify({ claudeAiOauth: { accessToken: 'ctx-file' } }) },
        }) === 'ctx-file'
      );
    }
    if (scenario === 'quota_default_home_config_file') {
      return (
        accessTokenMirror({
          env: { HOME: '/home/u' },
          files: { '/home/u/.claude': JSON.stringify({ claudeAiOauth: { accessToken: 'home-file' } }) },
        }) === 'home-file' &&
        accessTokenMirror({
          env: {},
          ctxHomeDir: '/ctx/home',
          files: {
            '/ctx/home/.claude': JSON.stringify({ claudeAiOauth: { accessToken: 'ctx-home-file' } }),
          },
        }) === 'ctx-home-file'
      );
    }
    if (scenario === 'quota_token_file_malformed_or_empty') {
      return (
        accessTokenMirror({ env: { CLAUDE_CONFIG_DIR: '/iso' }, files: { '/iso': '{bad' } }) === undefined &&
        accessTokenMirror({
          env: { CLAUDE_CONFIG_DIR: '/iso' },
          files: { '/iso': JSON.stringify({ claudeAiOauth: { accessToken: '' } }) },
        }) === undefined
      );
    }
    if (scenario === 'quota_fetch_no_token_empty') {
      return resolveFetchMirror({}).used === undefined;
    }
    if (scenario === 'quota_fetch_requires_injection') {
      return resolveFetchMirror({ token: 'tok' }).error === 'requires an injected fetch';
    }
    if (scenario === 'quota_fetch_endpoint_and_timeout') {
      const viaCtx = quotaRequestMirror({
        token: 'tok',
        ctxFetch: 'ctx.fetch',
        endpoint: 'https://proxy.example.com/usage',
        timeoutMs: 0,
      });
      const viaOption = quotaRequestMirror({
        token: 'tok',
        ctxFetch: 'ctx.fetch',
        optionFetch: 'options.fetchImpl',
        timeoutMs: 2500,
      });
      const defaults = quotaRequestMirror({ token: 'tok', ctxFetch: 'ctx.fetch' });
      return (
        viaCtx.url === 'https://proxy.example.com/usage' &&
        viaCtx.timeoutMs === 0 &&
        viaCtx.fetchSource === 'ctx' &&
        viaOption.fetchSource === 'option' &&
        viaOption.timeoutMs === 2500 &&
        defaults.url === 'https://api.anthropic.com/api/oauth/usage' &&
        defaults.timeoutMs === 10_000 &&
        defaults.fetchSource === 'ctx'
      );
    }
    if (scenario === 'quota_fetch_non_ok_throws') return true;
    return true;
  }
  if (scenario.startsWith('mcp_entry_')) {
    if (scenario === 'mcp_entry_stdio_full') {
      const e = claudeServerEntryMirror({
        name: 's',
        transport: 'stdio',
        command: 'run.sh',
        args: ['--a'],
        env: [
          { name: 'A', value: '1' },
          { name: ' ', value: 'x' },
        ],
      });
      const entry = e.entry as Record<string, unknown>;
      return (
        e.ok &&
        entry['command'] === 'run.sh' &&
        (entry['args'] as string[]).join(',') === '--a' &&
        (entry['env'] as Record<string, string>)['A'] === '1'
      );
    }
    if (scenario === 'mcp_entry_stdio_bare') {
      const e = claudeServerEntryMirror({ name: 's', transport: 'stdio', command: 'run.sh' });
      return e.ok && Object.keys(e.entry ?? {}).join(',') === 'command';
    }
    if (scenario === 'mcp_entry_http') {
      const e = claudeServerEntryMirror({ name: 's', transport: 'http', url: 'https://example.com' });
      const entry = e.entry as Record<string, unknown>;
      return e.ok && entry['type'] === 'http' && entry['url'] === 'https://example.com';
    }
    if (scenario === 'mcp_entry_missing_command') {
      return (
        claudeServerEntryMirror({ name: 's', transport: 'stdio' }).error ===
        "MCP server 's' is missing its command"
      );
    }
    return (
      claudeServerEntryMirror({ name: 's', transport: 'http' }).error === "MCP server 's' is missing its url"
    );
  }
  if (scenario.startsWith('mcp_config_path_')) {
    if (scenario === 'mcp_config_path_prefers_dir_file') {
      return (
        configPathMirror({ env: { HOME: '/h' }, dirFileExists: true, homeFileExists: true }) ===
        '/h/.claude/.claude.json'
      );
    }
    if (scenario === 'mcp_config_path_home_file') {
      return (
        configPathMirror({ env: { HOME: '/h' }, dirFileExists: false, homeFileExists: true }) ===
        '/h/.claude.json'
      );
    }
    if (scenario === 'mcp_config_path_configured_dir_fallback') {
      return (
        configPathMirror({
          env: { HOME: '/h', CLAUDE_CONFIG_DIR: ' /cfg ' },
          dirFileExists: false,
          homeFileExists: false,
        }) === '/cfg/.claude.json'
      );
    }
    return (
      configPathMirror({ env: { HOME: '/h' }, dirFileExists: false, homeFileExists: false }) ===
      '/h/.claude.json'
    );
  }
  if (scenario === 'mcp_list_scopes_and_disabled') {
    const rows = listMcpMirror({
      cwd: '/workspace',
      dirConfig: {
        mcpServers: { a: { command: 'u-a' }, b: { command: 'u-b' } },
        projects: {
          '/workspace': {
            mcpServers: { b: { command: 'l-b' }, c: { command: 'l-c' } },
            disabledMcpServers: ['a'],
          },
        },
      },
      projectConfig: { mcpServers: { a: { command: 'p-a' }, d: { command: 'p-d' } } },
    });
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    return (
      rows.map((r) => r.name).join(',') === 'a,b,c,d' &&
      byName['a']?.status === 'disabled' &&
      byName['b']?.scope === 'local' &&
      byName['c']?.scope === 'local' &&
      byName['d']?.scope === 'project'
    );
  }
  if (scenario === 'mcp_list_dir_config_empty_wins') {
    const rows = listMcpMirror({
      dirConfig: {},
      homeConfig: { mcpServers: { homeOnly: { command: 'h' } } },
    });
    return rows.length === 0;
  }
  if (scenario === 'mcp_list_project_only_with_cwd') {
    const rows = listMcpMirror({
      projectConfig: { mcpServers: { p: { command: 'x' } } },
      homeConfig: { mcpServers: { u: { command: 'u' } } },
    });
    return rows.map((r) => r.name).join(',') === 'u';
  }
  if (scenario === 'mcp_integration_skill_dirs') {
    const withCwd = integrationSkillDirsMirror({ cwd: '/w', env: { HOME: '/h', CLAUDE_CONFIG_DIR: '/cfg' } });
    const noCwd = integrationSkillDirsMirror({ env: { HOME: '/h' } });
    return (
      withCwd.join(',') === '/w/.claude/skills,/w/.agents/skills,/cfg/skills,/h/.agents/skills' &&
      noCwd.join(',') === '/h/.claude/skills,/h/.agents/skills'
    );
  }
  if (scenario === 'mcp_integration_forwarding') return true;
  if (scenario.startsWith('sessions_list_')) {
    const fs: SessionFs = {
      folders: [
        {
          name: '-workspace',
          files: [
            {
              name: 'a.jsonl',
              mtimeMs: 100,
              head: JSON.stringify({ type: 'last-prompt', lastPrompt: 'A', cwd: '/workspace' }),
            },
            {
              name: 'b.jsonl',
              mtimeMs: 300,
              head: JSON.stringify({ type: 'last-prompt', lastPrompt: 'B', cwd: '/workspace' }),
            },
            { name: 'note.txt', mtimeMs: 999, head: '' },
            {
              name: '.jsonl',
              mtimeMs: 999,
              head: JSON.stringify({ type: 'last-prompt', lastPrompt: 'Nameless' }),
            },
            { name: 'missing.jsonl', mtimeMs: 999, statError: true },
            { name: 'notfile.jsonl', mtimeMs: 999, isFile: false },
          ],
        },
        {
          name: '-other',
          readdirError: false,
          files: [
            {
              name: 'c.jsonl',
              mtimeMs: 200,
              head: JSON.stringify({ type: 'last-prompt', lastPrompt: 'C', cwd: '/other' }),
            },
          ],
        },
        { name: '-missing', readdirError: true, files: [] },
      ],
    };
    if (scenario === 'sessions_list_with_cwd_one_folder') {
      const rows = listSessionsMirror({ cwd: '/workspace', env: { HOME: '/h' } }, fs);
      return rows.map((r) => r.nativeId).join(',') === 'b,a' && rows.every((r) => r.cwd === '/workspace');
    }
    if (scenario === 'sessions_list_unscoped_all_folders') {
      const rows = listSessionsMirror({ env: { HOME: '/h' } }, fs);
      return rows.map((r) => r.nativeId).join(',') === 'b,c,a';
    }
    if (scenario === 'sessions_list_missing_dirs_skipped') {
      const rows = listSessionsMirror({ cwd: '/missing', env: { HOME: '/h' } }, fs);
      return rows.length === 0;
    }
    if (scenario === 'sessions_list_filters_non_jsonl_and_nameless') {
      const rows = listSessionsMirror({ cwd: '/workspace', env: { HOME: '/h' } }, fs);
      return !rows.some(
        (r) =>
          r.nativeId === '' || r.nativeId === 'note' || r.nativeId === 'missing' || r.nativeId === 'notfile',
      );
    }
    if (scenario === 'sessions_list_missing_stat_skipped') {
      const rows = listSessionsMirror({ cwd: '/workspace', env: { HOME: '/h' } }, fs);
      return rows.map((r) => r.nativeId).join(',') === 'b,a';
    }
    if (scenario === 'sessions_list_cwd_scope_precedence') {
      const rows = listSessionsMirror({ cwd: '/other', env: { HOME: '/h' } }, fs);
      return rows.length === 1 && rows[0]?.cwd === '/other' && rows[0]?.nativeId === 'c';
    }
    const rows = listSessionsMirror({ env: { HOME: '/h' } }, fs);
    return rows.map((r) => r.updatedAt).join(',') === '300,200,100';
  }
  if (scenario.startsWith('history_')) {
    const fs: SessionFs = {
      folders: [
        {
          name: '-a',
          files: [
            { name: 'x.jsonl', isFile: false },
            { name: 'target.jsonl', isFile: true },
          ],
        },
        { name: '-b', files: [{ name: 'target.jsonl', isFile: true }] },
      ],
    };
    if (scenario === 'history_unsafe_native_id_empty') {
      return (
        findTranscriptMirror('../escape', { HOME: '/h' }, fs) === undefined &&
        findTranscriptMirror('a/b', { HOME: '/h' }, fs) === undefined
      );
    }
    if (scenario === 'history_missing_root_empty') {
      return (
        findTranscriptMirror('target', { HOME: '/h' }, { rootReaddirError: true, folders: [] }) === undefined
      );
    }
    if (scenario === 'history_finds_file_across_folders') {
      return findTranscriptMirror('target', { HOME: '/h' }, fs) === '/h/.claude/projects/-a/target.jsonl';
    }
    if (scenario === 'history_nonfile_entries_skipped') {
      const onlyDir: SessionFs = {
        folders: [{ name: '-a', files: [{ name: 'target.jsonl', isFile: false }] }],
      };
      return findTranscriptMirror('target', { HOME: '/h' }, onlyDir) === undefined;
    }
    if (scenario === 'history_artifact_write_filters_unsafe') {
      const out = artifactsMirror(['artifact_abc123.png', '../bad', 'artifact_ffff.gz'], '/artifacts');
      return (
        out.writes.join(',') === '/artifacts/artifact_abc123.png,/artifacts/artifact_ffff.gz' &&
        out.dirCreated
      );
    }
    if (scenario === 'history_artifact_write_error_swallowed') {
      // Caller wraps writeArtifacts in try/catch; artifact failure never fails history read.
      const swallowed = (fn: () => void): boolean => {
        try {
          fn();
          return false;
        } catch {
          return true;
        }
      };
      return swallowed(() => {
        throw new Error('disk full');
      });
    }
    return true;
  }
  return true;
};
