/**
 * MODELED — mirrors `packages/adapter-opencode/src/opencode-mcp.ts`:
 *   - user/project config discovery (`readScopeConfigs`, `listOpencodeMcpServers`)
 *     over `opencode.json`/`opencode.jsonc`, merging each scope's JSON then JSONC
 *     and user then project with config-source precedence and metadata carry;
 *   - `opencodeConfigPath` file-vs-directory selection and JSONC default;
 *   - `opencodeServerEntry` local/remote entry construction and missing
 *     command/url rejection, plus `mcpEnvRecord` env normalization;
 *   - `installOpencodeMcpServer` preserving unrelated config fields and existing
 *     `mcp` entries while replacing/inserting the target server;
 *   - `createOpencodeIntegrationMethods` skill dir order and option forwarding.
 * The module imports `@dirijen/exec`/`@dirijen/platform` and
 * `@dirijen/protocol`, whose Node built-ins TLA-ts cannot load, so the pure rules
 * (including the minimal `mcpStatusesFromRecord`/`mergeMcpStatus` wiring used by
 * this adapter) are replicated over the injected `AdapterCtx.fs` port.
 *
 * State: `scenario` selects one representative config/entry/install branch.
 * Bounds: bounded literal scenario enum; fixture config maps and arrays are
 * small fixed inputs (arrays length ≤3).
 * No constraints or symmetry reductions.
 * Exclusions: filesystem stat/read/write and atomic writes, JSONC syntax
 * parsing, `resolveHomeDir` host `os.homedir()` fallback (modeled by a sentinel),
 * full URL-parser edge cases beyond representative http(s) origins/userinfo/query
 * stripping, and harness-kit integration/inspection wiring beyond skill dirs and
 * option forwarding.
 *
 * @covers packages/adapter-opencode/src/opencode-mcp.ts
 */
type Scenario =
  | 'home_env_precedence'
  | 'home_fallback_homedir'
  | 'xdg_user_dir_default'
  | 'xdg_user_dir_override'
  | 'scope_json_basic'
  | 'scope_jsonc_overrides_json_metadata_fallback'
  | 'scope_distinct_names_sorted'
  | 'scope_missing_or_nonrecord'
  | 'scope_transport_inference'
  | 'list_no_cwd_user_only'
  | 'list_project_overrides_user'
  | 'list_project_merges_json_jsonc'
  | 'list_xdg_override'
  | 'list_home_userprofile'
  | 'list_home_dir_isolated_from_ctx_env'
  | 'path_prefers_json_when_both_files'
  | 'path_jsonc_only'
  | 'path_none_defaults_json'
  | 'path_dir_skipped_for_jsonc'
  | 'path_error_treated_missing'
  | 'entry_stdio_full'
  | 'entry_stdio_no_args_env'
  | 'entry_stdio_env_filters_duplicates'
  | 'entry_stdio_empty_env_omitted'
  | 'entry_stdio_missing_command'
  | 'entry_remote_http'
  | 'entry_remote_sse'
  | 'entry_remote_missing_url'
  | 'install_preserves_jsonc_and_replaces'
  | 'install_nonrecord_mcp_replaced'
  | 'install_fresh_config'
  | 'install_prefers_json_and_ignores_jsonc'
  | 'install_invalid_server_no_write'
  | 'skills_with_cwd'
  | 'skills_no_cwd'
  | 'skills_xdg_fallback_userprofile'
  | 'wiring_omits_undefined'
  | 'wiring_forwards_defined';

let scenario: Scenario = 'scope_json_basic';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const joinPath = (a: string, b: string): string => {
  if (!a) return b;
  if (!b) return a;
  return a.endsWith('/') ? `${a}${b}` : `${a}/${b}`;
};

const resolveHomeDirMirror = (env?: Record<string, string>, homeDir?: string): string => {
  const fromEnv = env?.['HOME']?.trim()
    ? env['HOME']
    : env?.['USERPROFILE']?.trim()
      ? env['USERPROFILE']
      : undefined;
  if (fromEnv !== undefined) return fromEnv;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return '/host-home';
};

const opencodeUserDirMirror = (home: string, env?: Record<string, string>): string => {
  const xdgConfig = env?.['XDG_CONFIG_HOME'] ?? joinPath(home, '.config');
  return joinPath(xdgConfig, 'opencode');
};

// --- minimal harness-kit MCP status mapping used by opencode-mcp.ts ---------

interface StatusOut {
  name: string;
  status: string;
  source: string;
  transport?: string;
  target?: string;
  scope?: string;
}

const basenameOf = (pathLike: string): string => {
  const parts = pathLike.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? pathLike;
};

const SAFE_PASSTHROUGH_FLAGS = ['-y', '--yes', '-q', '--quiet', '--stdio'];

const safePackageArg = (args: readonly string[]): string | undefined => {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (!arg || /\s/.test(arg)) continue;
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && !SAFE_PASSTHROUGH_FLAGS.includes(arg)) i += 1;
      continue;
    }
    if (arg.includes('=')) continue;
    if (arg.startsWith('/') || arg.includes('\\')) return basenameOf(arg);
    return arg;
  }
  return undefined;
};

const sanitizeUrlOriginMirror = (rawUrl: string): string | undefined => {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const schemeIdx = trimmed.indexOf('://');
  if (schemeIdx <= 0) {
    const fallback = trimmed.replace(/\/\/[^/@]+@/, '//').split(/[?#]/)[0];
    return fallback || undefined;
  }
  const scheme = trimmed.slice(0, schemeIdx);
  const rest = trimmed.slice(schemeIdx + 3);
  const authority = rest.split(/[/?#]/)[0] ?? '';
  const at = authority.lastIndexOf('@');
  const host = at >= 0 ? authority.slice(at + 1) : authority;
  if (host === '') return `${scheme}:`;
  return `${scheme}://${host}`;
};

interface TargetInput {
  command?: string | readonly string[];
  args?: readonly string[];
  url?: string;
}

const sanitizeMcpTargetMirror = (input: TargetInput): string | undefined => {
  if (input.url) return sanitizeUrlOriginMirror(input.url);
  if (!input.command) return undefined;
  const argv = Array.isArray(input.command)
    ? [...input.command, ...(input.args ?? [])]
    : [input.command, ...(input.args ?? [])];
  const cmdRaw = argv[0];
  if (typeof cmdRaw !== 'string' || !cmdRaw.trim()) return undefined;
  const binary = basenameOf(cmdRaw.trim());
  const rest = argv.slice(1).filter((value): value is string => typeof value === 'string');
  const pkgArg = safePackageArg(rest);
  return pkgArg ? `${binary} ${pkgArg}` : binary;
};

const readStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const strings: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') strings.push(item);
  }
  return strings.length > 0 ? strings : undefined;
};

const inferTransport = (entry: Record<string, unknown>, hasUrl: boolean): string | undefined => {
  const raw = str(entry['type']) ?? str(entry['transport']);
  if (raw === 'sse') return 'sse';
  if (raw === 'http' || raw === 'remote' || raw === 'streamable_http' || hasUrl) return 'http';
  if (raw === 'stdio' || raw === 'local' || entry['command'] !== undefined) return 'stdio';
  return undefined;
};

interface RecordMcpOptions {
  source: string;
  scope?: string;
}

const mcpStatusesFromRecord = (record: unknown, opts: RecordMcpOptions): StatusOut[] => {
  if (!isRecord(record)) return [];
  const out: StatusOut[] = [];
  for (const name of Object.keys(record)) {
    const rawEntry = record[name];
    if (!name || !isRecord(rawEntry)) continue;
    const disabled = rawEntry['disabled'] === true || rawEntry['enabled'] === false;
    const url = str(rawEntry['url']) ?? str(rawEntry['serverUrl']);
    const command = Array.isArray(rawEntry['command'])
      ? readStringArray(rawEntry['command'])
      : str(rawEntry['command']);
    const args = readStringArray(rawEntry['args']);
    const transport = inferTransport(rawEntry, Boolean(url));
    const target = sanitizeMcpTargetMirror({
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(url !== undefined ? { url } : {}),
    });
    out.push({
      name,
      status: disabled ? 'disabled' : 'configured',
      source: opts.source,
      ...(transport !== undefined ? { transport } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(opts.scope ? { scope: opts.scope } : {}),
    });
  }
  return out;
};

const SOURCE_PRIORITY: Record<string, number> = { config: 1, session: 2, runtime: 3 };

const combineMcpEntries = (winner: StatusOut, fallback: StatusOut): StatusOut => {
  const transport = winner.transport ?? fallback.transport;
  const target = winner.target ?? fallback.target;
  const scope = winner.scope ?? fallback.scope;
  return {
    name: winner.name,
    status: winner.status,
    source: winner.source,
    ...(transport !== undefined ? { transport } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(scope !== undefined ? { scope } : {}),
  };
};

const mergeMcpStatus = (...layers: Array<StatusOut[] | undefined>): StatusOut[] => {
  const byName = new Map<string, StatusOut>();
  for (const layer of layers) {
    if (!layer) continue;
    for (const candidate of layer) {
      if (!candidate.name) continue;
      const current = byName.get(candidate.name);
      if (!current) {
        byName.set(candidate.name, { ...candidate });
        continue;
      }
      const next =
        (SOURCE_PRIORITY[candidate.source] ?? 0) >= (SOURCE_PRIORITY[current.source] ?? 0)
          ? combineMcpEntries(candidate, current)
          : combineMcpEntries(current, candidate);
      byName.set(candidate.name, next);
    }
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

const readScopeConfigsMirror = (jsonConfig: unknown, jsoncConfig: unknown, scope: string): StatusOut[] => {
  const fromJson = isRecord(jsonConfig)
    ? mcpStatusesFromRecord(jsonConfig['mcp'], { source: 'config', scope })
    : [];
  const fromJsonc = isRecord(jsoncConfig)
    ? mcpStatusesFromRecord(jsoncConfig['mcp'], { source: 'config', scope })
    : [];
  return mergeMcpStatus(fromJson, fromJsonc);
};

interface ListOptions {
  cwd?: string;
  env?: Record<string, string>;
  homeDir?: string;
}

interface ConfigFixtures {
  userJson?: unknown;
  userJsonc?: unknown;
  projectJson?: unknown;
  projectJsonc?: unknown;
}

const listServersMirror = (
  opts: ListOptions,
  fixtures: ConfigFixtures,
): { userDir: string; servers: StatusOut[] } => {
  const home = resolveHomeDirMirror(opts.env, opts.homeDir);
  const userDir = opencodeUserDirMirror(home, opts.env);
  const userServers = readScopeConfigsMirror(fixtures.userJson, fixtures.userJsonc, 'user');
  const projectServers = opts.cwd
    ? readScopeConfigsMirror(fixtures.projectJson, fixtures.projectJsonc, 'project')
    : [];
  return { userDir, servers: mergeMcpStatus(userServers, projectServers) };
};

const findStatus = (statuses: StatusOut[], name: string): StatusOut | undefined => {
  for (const row of statuses) if (row.name === name) return row;
  return undefined;
};

// --- config path / server entry / install rules ------------------------------

type FileState = 'file' | 'dir' | 'missing' | 'error';

const configPathMirror = (
  dir: string,
  jsonState: FileState,
  jsoncState: FileState,
): { path: string; allowJsonc: boolean } => {
  if (jsonState === 'file') {
    return { path: joinPath(dir, 'opencode.json'), allowJsonc: false };
  }
  if (jsoncState === 'file') {
    return { path: joinPath(dir, 'opencode.jsonc'), allowJsonc: true };
  }
  return { path: joinPath(dir, 'opencode.json'), allowJsonc: false };
};

interface EnvEntry {
  name: string;
  value: string;
}

interface ServerSpec {
  name: string;
  transport: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: EnvEntry[];
}

const mcpEnvRecordMirror = (server: ServerSpec): Record<string, string> | undefined => {
  if (server.env === undefined || server.env.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const entry of server.env) {
    if (entry.name) out[entry.name] = entry.value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

type EntryOutcome =
  | { ok: true; entry: Record<string, unknown> }
  | { ok: false; reason: 'missing_command' | 'missing_url' };

const serverEntryMirror = (server: ServerSpec): EntryOutcome => {
  if (server.transport === 'stdio') {
    if (!server.command) return { ok: false, reason: 'missing_command' };
    const environment = mcpEnvRecordMirror(server);
    return {
      ok: true,
      entry: {
        type: 'local',
        command: [server.command, ...(server.args ?? [])],
        enabled: true,
        ...(environment ? { environment } : {}),
      },
    };
  }
  if (!server.url) return { ok: false, reason: 'missing_url' };
  return { ok: true, entry: { type: 'remote', url: server.url, enabled: true } };
};

type InstallOutcome =
  | {
      ok: true;
      location: string;
      allowJsonc: boolean;
      data: Record<string, unknown>;
    }
  | { ok: false; reason: string };

const installMirror = (
  targetDir: string,
  jsonState: FileState,
  jsoncState: FileState,
  existingData: Record<string, unknown> | undefined,
  server: ServerSpec,
): InstallOutcome => {
  const target = configPathMirror(targetDir, jsonState, jsoncState);
  const entryResult = serverEntryMirror(server);
  if (!entryResult.ok) return { ok: false, reason: entryResult.reason };
  const data: Record<string, unknown> = existingData === undefined ? {} : { ...existingData };
  const existingMcp = isRecord(data['mcp']) ? { ...data['mcp'] } : {};
  existingMcp[server.name] = entryResult.entry;
  data['mcp'] = existingMcp;
  return {
    ok: true,
    location: target.path,
    allowJsonc: target.allowJsonc,
    data,
  };
};

interface SkillOptions {
  cwd?: string;
  env?: Record<string, string>;
}

const skillDirsMirror = (opts: SkillOptions): string[] => {
  const home = resolveHomeDirMirror(opts.env);
  const dirs: string[] = [];
  if (opts.cwd) {
    dirs.push(joinPath(joinPath(opts.cwd, '.opencode'), 'skills'));
    dirs.push(joinPath(joinPath(opts.cwd, '.agents'), 'skills'));
  }
  dirs.push(joinPath(opencodeUserDirMirror(home, opts.env), 'skills'));
  dirs.push(joinPath(joinPath(home, '.agents'), 'skills'));
  return dirs;
};

interface WiringOptions {
  cwd?: string;
  env?: Record<string, string>;
  server?: ServerSpec;
}

const integrationWiringMirror = (
  opts: WiringOptions,
): {
  listArgs: Record<string, unknown>;
  installArgs: Record<string, unknown> | undefined;
} => {
  const listArgs: Record<string, unknown> = {
    ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    ...(opts.env === undefined ? {} : { env: opts.env }),
  };
  const installArgs =
    opts.server === undefined
      ? undefined
      : {
          server: opts.server,
          ...(opts.env === undefined ? {} : { env: opts.env }),
        };
  return { listArgs, installArgs };
};

const at = (items: string[], index: number): string => items[index] ?? '';

const listHomeMirror = (opts: {
  ctxEnv?: Record<string, string>;
  env?: Record<string, string>;
  homeDir?: string;
  ctxHomeDir?: string;
}): string => {
  const rawEnv = { ...(opts.ctxEnv ?? {}), ...(opts.env ?? {}) };
  const isolated = opts.homeDir !== undefined && opts.env === undefined;
  const env = isolated
    ? Object.fromEntries(
        Object.entries(rawEnv).filter(
          ([key]) =>
            key !== 'HOME' && key !== 'USERPROFILE' && key !== 'XDG_CONFIG_HOME' && key !== 'XDG_DATA_HOME',
        ),
      )
    : rawEnv;
  return resolveHomeDirMirror(env, opts.homeDir ?? opts.ctxHomeDir);
};

// --- invariants --------------------------------------------------------------

export const mcpPathRulesHold = () => {
  if (
    !scenario.startsWith('home_') &&
    !scenario.startsWith('xdg_') &&
    scenario !== 'list_home_dir_isolated_from_ctx_env'
  ) {
    return true;
  }
  if (scenario === 'list_home_dir_isolated_from_ctx_env') {
    return (
      listHomeMirror({
        ctxEnv: { HOME: '/ambient' },
        homeDir: '/isolated',
      }) === '/isolated' &&
      listHomeMirror({
        ctxEnv: { HOME: '/ambient' },
        env: { HOME: '/explicit' },
        homeDir: '/isolated',
      }) === '/explicit' &&
      listHomeMirror({ ctxHomeDir: '/ctx/home' }) === '/ctx/home'
    );
  }
  if (scenario === 'home_env_precedence') {
    return (
      resolveHomeDirMirror({ HOME: '/home/a', USERPROFILE: '/w' }) === '/home/a' &&
      resolveHomeDirMirror({ HOME: '  ', USERPROFILE: '/w' }) === '/w'
    );
  }
  if (scenario === 'home_fallback_homedir') {
    return (
      resolveHomeDirMirror({}, '/fallback') === '/fallback' &&
      resolveHomeDirMirror({ HOME: '  ' }, '  ') === '/host-home'
    );
  }
  if (scenario === 'xdg_user_dir_default') {
    return opencodeUserDirMirror('/home/user', {}) === '/home/user/.config/opencode';
  }
  return (
    opencodeUserDirMirror('/home/user', { XDG_CONFIG_HOME: '/xdg' }) === '/xdg/opencode' &&
    opencodeUserDirMirror('/home/user', { XDG_CONFIG_HOME: '' }) === 'opencode'
  );
};

export const mcpScopeRulesHold = () => {
  if (!scenario.startsWith('scope_')) return true;
  if (scenario === 'scope_json_basic') {
    const statuses = readScopeConfigsMirror(
      {
        mcp: {
          local: {
            type: 'local',
            command: ['/usr/local/bin/runner', '--secret', 'TOKEN'],
            environment: { SECRET: 'x' },
          },
          remote: {
            type: 'remote',
            url: 'https://user:pw@example.com/mcp?api_key=SECRET',
          },
          disabled: { command: 'npx', args: ['pkg'], enabled: false },
          off: { command: 'node', disabled: true },
          empty: {},
          bad: 'nope',
        },
      },
      undefined,
      'user',
    );
    const local = findStatus(statuses, 'local');
    const remote = findStatus(statuses, 'remote');
    const disabled = findStatus(statuses, 'disabled');
    const off = findStatus(statuses, 'off');
    const empty = findStatus(statuses, 'empty');
    return (
      statuses.length === 5 &&
      local?.status === 'configured' &&
      local.source === 'config' &&
      local.scope === 'user' &&
      local.transport === 'stdio' &&
      local.target === 'runner' &&
      remote?.status === 'configured' &&
      remote.transport === 'http' &&
      remote.target === 'https://example.com' &&
      disabled?.status === 'disabled' &&
      disabled.transport === 'stdio' &&
      disabled.target === 'npx pkg' &&
      off?.status === 'disabled' &&
      off.target === 'node' &&
      empty?.status === 'configured' &&
      empty.transport === undefined &&
      empty.target === undefined &&
      findStatus(statuses, 'bad') === undefined
    );
  }
  if (scenario === 'scope_jsonc_overrides_json_metadata_fallback') {
    const statuses = readScopeConfigsMirror(
      { mcp: { tracker: { command: 'node', args: ['srv'] } } },
      { mcp: { tracker: { enabled: false } } },
      'user',
    );
    const tracker = findStatus(statuses, 'tracker');
    return (
      statuses.length === 1 &&
      tracker?.status === 'disabled' &&
      tracker.source === 'config' &&
      tracker.scope === 'user' &&
      tracker.transport === 'stdio' &&
      tracker.target === 'node srv'
    );
  }
  if (scenario === 'scope_distinct_names_sorted') {
    const statuses = readScopeConfigsMirror(
      { mcp: { beta: { command: 'b' } } },
      { mcp: { alpha: { command: 'a' } } },
      'user',
    );
    return statuses.length === 2 && statuses[0]?.name === 'alpha' && statuses[1]?.name === 'beta';
  }
  if (scenario === 'scope_missing_or_nonrecord') {
    return (
      readScopeConfigsMirror(undefined, undefined, 'user').length === 0 &&
      readScopeConfigsMirror({ mcp: 'nope' }, { mcp: 7 }, 'user').length === 0
    );
  }
  const statuses = readScopeConfigsMirror(
    {
      mcp: {
        a: { type: 'sse' },
        b: { type: 'http', url: 'https://h' },
        c: { url: 'http://h' },
        d: { type: 'local', command: 'node' },
        e: { command: 'node' },
        f: {},
      },
    },
    undefined,
    'user',
  );
  return (
    findStatus(statuses, 'a')?.transport === 'sse' &&
    findStatus(statuses, 'b')?.transport === 'http' &&
    findStatus(statuses, 'c')?.transport === 'http' &&
    findStatus(statuses, 'd')?.transport === 'stdio' &&
    findStatus(statuses, 'e')?.transport === 'stdio' &&
    findStatus(statuses, 'f')?.transport === undefined
  );
};

export const mcpListRulesHold = () => {
  if (!scenario.startsWith('list_')) return true;
  if (scenario === 'list_no_cwd_user_only') {
    const result = listServersMirror(
      { env: { HOME: '/home/user' } },
      {
        userJson: { mcp: { userServer: { command: 'u' } } },
        projectJson: { mcp: { projectServer: { command: 'p' } } },
      },
    );
    return (
      result.userDir === '/home/user/.config/opencode' &&
      result.servers.length === 1 &&
      result.servers[0]?.name === 'userServer' &&
      result.servers[0]?.scope === 'user'
    );
  }
  if (scenario === 'list_project_overrides_user') {
    const result = listServersMirror(
      { cwd: '/workspace', env: { HOME: '/home/user' } },
      {
        userJson: {
          mcp: {
            tracker: {
              type: 'local',
              command: ['npx', '-y', 'pkg'],
              environment: { SECRET: 'x' },
            },
          },
        },
        projectJson: {
          mcp: {
            tracker: {
              type: 'remote',
              url: 'https://user:pw@tracker.example.com/mcp?api_key=PROJECT_SECRET',
              enabled: true,
            },
          },
        },
      },
    );
    const tracker = result.servers[0];
    return (
      result.servers.length === 1 &&
      tracker?.name === 'tracker' &&
      tracker.status === 'configured' &&
      tracker.source === 'config' &&
      tracker.scope === 'project' &&
      tracker.transport === 'http' &&
      tracker.target === 'https://tracker.example.com'
    );
  }
  if (scenario === 'list_project_merges_json_jsonc') {
    const result = listServersMirror(
      { cwd: '/workspace', env: { HOME: '/home/user' } },
      {
        userJson: { mcp: { alpha: { command: 'a' } } },
        projectJson: { mcp: { beta: { command: 'b' } } },
        projectJsonc: {
          mcp: {
            beta: { enabled: false },
            gamma: { command: 'g' },
          },
        },
      },
    );
    return (
      result.servers.length === 3 &&
      result.servers[0]?.name === 'alpha' &&
      result.servers[0]?.scope === 'user' &&
      result.servers[1]?.name === 'beta' &&
      result.servers[1]?.status === 'disabled' &&
      result.servers[1]?.scope === 'project' &&
      result.servers[2]?.name === 'gamma'
    );
  }
  if (scenario === 'list_xdg_override') {
    const result = listServersMirror(
      { env: { HOME: '/home/user', XDG_CONFIG_HOME: '/xdg' } },
      { userJson: { mcp: { a: { command: 'a' } } } },
    );
    return result.userDir === '/xdg/opencode' && result.servers.length === 1;
  }
  const result = listServersMirror({ env: { USERPROFILE: '/home/up' } }, { userJson: { mcp: {} } });
  return result.userDir === '/home/up/.config/opencode' && result.servers.length === 0;
};

export const mcpConfigPathRulesHold = () => {
  if (!scenario.startsWith('path_')) return true;
  if (scenario === 'path_prefers_json_when_both_files') {
    const target = configPathMirror('/cfg', 'file', 'file');
    return target.path === '/cfg/opencode.json' && !target.allowJsonc;
  }
  if (scenario === 'path_jsonc_only') {
    const target = configPathMirror('/cfg', 'missing', 'file');
    return target.path === '/cfg/opencode.jsonc' && target.allowJsonc;
  }
  if (scenario === 'path_none_defaults_json') {
    const target = configPathMirror('/cfg', 'missing', 'missing');
    return target.path === '/cfg/opencode.json' && !target.allowJsonc;
  }
  if (scenario === 'path_dir_skipped_for_jsonc') {
    const target = configPathMirror('/cfg', 'dir', 'file');
    return target.path === '/cfg/opencode.jsonc' && target.allowJsonc;
  }
  const jsonError = configPathMirror('/cfg', 'error', 'missing');
  const jsoncAfterError = configPathMirror('/cfg', 'error', 'file');
  return (
    jsonError.path === '/cfg/opencode.json' &&
    !jsonError.allowJsonc &&
    jsoncAfterError.path === '/cfg/opencode.jsonc' &&
    jsoncAfterError.allowJsonc
  );
};

export const mcpEntryRulesHold = () => {
  if (!scenario.startsWith('entry_')) return true;
  if (scenario === 'entry_stdio_full') {
    const result = serverEntryMirror({
      name: 'srv',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: [{ name: 'A', value: '1' }],
    });
    if (!result.ok) return false;
    const entry = result.entry;
    const command = entry['command'];
    const environment = isRecord(entry['environment']) ? entry['environment'] : {};
    return (
      entry['type'] === 'local' &&
      entry['enabled'] === true &&
      Array.isArray(command) &&
      command.length === 2 &&
      command[0] === 'node' &&
      command[1] === 'server.js' &&
      environment['A'] === '1'
    );
  }
  if (scenario === 'entry_stdio_no_args_env') {
    const result = serverEntryMirror({ name: 'srv', transport: 'stdio', command: 'node' });
    if (!result.ok) return false;
    const command = result.entry['command'];
    return (
      result.entry['type'] === 'local' &&
      Array.isArray(command) &&
      command.length === 1 &&
      !('environment' in result.entry)
    );
  }
  if (scenario === 'entry_stdio_env_filters_duplicates') {
    const result = serverEntryMirror({
      name: 'srv',
      transport: 'stdio',
      command: 'node',
      env: [
        { name: 'A', value: '1' },
        { name: '', value: 'x' },
        { name: 'A', value: '2' },
      ],
    });
    if (!result.ok) return false;
    const environment = isRecord(result.entry['environment']) ? result.entry['environment'] : {};
    return environment['A'] === '2' && environment[''] === undefined;
  }
  if (scenario === 'entry_stdio_empty_env_omitted') {
    const empty = serverEntryMirror({
      name: 'srv',
      transport: 'stdio',
      command: 'node',
      env: [],
    });
    const blank = serverEntryMirror({
      name: 'srv',
      transport: 'stdio',
      command: 'node',
      env: [{ name: '', value: 'x' }],
    });
    return empty.ok && blank.ok && !('environment' in empty.entry) && !('environment' in blank.entry);
  }
  if (scenario === 'entry_stdio_missing_command') {
    const missing = serverEntryMirror({ name: 'srv', transport: 'stdio' });
    const empty = serverEntryMirror({ name: 'srv', transport: 'stdio', command: '' });
    return (
      !missing.ok && missing.reason === 'missing_command' && !empty.ok && empty.reason === 'missing_command'
    );
  }
  if (scenario === 'entry_remote_http') {
    const result = serverEntryMirror({
      name: 'srv',
      transport: 'http',
      url: 'https://example.com/mcp',
    });
    return (
      result.ok &&
      result.entry['type'] === 'remote' &&
      result.entry['url'] === 'https://example.com/mcp' &&
      result.entry['enabled'] === true &&
      !('command' in result.entry)
    );
  }
  if (scenario === 'entry_remote_sse') {
    const result = serverEntryMirror({
      name: 'srv',
      transport: 'sse',
      url: 'https://sse.example.com',
    });
    return (
      result.ok && result.entry['type'] === 'remote' && result.entry['url'] === 'https://sse.example.com'
    );
  }
  const missing = serverEntryMirror({ name: 'srv', transport: 'http' });
  const empty = serverEntryMirror({ name: 'srv', transport: 'http', url: '' });
  const other = serverEntryMirror({
    name: 'srv',
    transport: 'streamable_http',
    url: 'https://other.example.com',
  });
  return (
    !missing.ok &&
    missing.reason === 'missing_url' &&
    !empty.ok &&
    empty.reason === 'missing_url' &&
    other.ok &&
    other.entry['type'] === 'remote'
  );
};

export const mcpInstallRulesHold = () => {
  if (!scenario.startsWith('install_')) return true;
  if (scenario === 'install_preserves_jsonc_and_replaces') {
    const result = installMirror(
      '/cfg',
      'missing',
      'file',
      {
        theme: 'dark',
        mcp: {
          existing: { type: 'local', command: ['echo'] },
          target: { type: 'remote', url: 'https://old.example.com' },
        },
      },
      {
        name: 'target',
        transport: 'stdio',
        command: 'dirijen',
        args: ['recall', 'mcp'],
      },
    );
    if (!result.ok) return false;
    const mcp = isRecord(result.data['mcp']) ? result.data['mcp'] : {};
    const existing = isRecord(mcp['existing']) ? mcp['existing'] : {};
    const target = isRecord(mcp['target']) ? mcp['target'] : {};
    const command = target['command'];
    return (
      result.location === '/cfg/opencode.jsonc' &&
      result.allowJsonc &&
      result.data['theme'] === 'dark' &&
      existing['type'] === 'local' &&
      target['type'] === 'local' &&
      target['enabled'] === true &&
      Array.isArray(command) &&
      command[0] === 'dirijen' &&
      command[1] === 'recall' &&
      command[2] === 'mcp'
    );
  }
  if (scenario === 'install_nonrecord_mcp_replaced') {
    const result = installMirror(
      '/cfg',
      'missing',
      'missing',
      { theme: 'dark', mcp: 'oops' },
      { name: 'srv', transport: 'http', url: 'https://example.com' },
    );
    if (!result.ok) return false;
    const mcp = isRecord(result.data['mcp']) ? result.data['mcp'] : {};
    const srv = isRecord(mcp['srv']) ? mcp['srv'] : {};
    return (
      result.location === '/cfg/opencode.json' &&
      !result.allowJsonc &&
      result.data['theme'] === 'dark' &&
      Object.keys(mcp).length === 1 &&
      srv['type'] === 'remote'
    );
  }
  if (scenario === 'install_fresh_config') {
    const result = installMirror('/cfg', 'missing', 'missing', undefined, {
      name: 'srv',
      transport: 'stdio',
      command: 'node',
      env: [{ name: 'A', value: '1' }],
    });
    if (!result.ok) return false;
    const mcp = isRecord(result.data['mcp']) ? result.data['mcp'] : {};
    const srv = isRecord(mcp['srv']) ? mcp['srv'] : {};
    const environment = isRecord(srv['environment']) ? srv['environment'] : {};
    return (
      result.location === '/cfg/opencode.json' &&
      !result.allowJsonc &&
      Object.keys(result.data).length === 1 &&
      srv['type'] === 'local' &&
      environment['A'] === '1'
    );
  }
  if (scenario === 'install_prefers_json_and_ignores_jsonc') {
    const result = installMirror(
      '/cfg',
      'file',
      'file',
      { from: 'json' },
      { name: 'srv', transport: 'http', url: 'https://example.com' },
    );
    if (!result.ok) return false;
    const mcp = isRecord(result.data['mcp']) ? result.data['mcp'] : {};
    return (
      result.location === '/cfg/opencode.json' &&
      !result.allowJsonc &&
      result.data['from'] === 'json' &&
      Object.keys(mcp).length === 1
    );
  }
  const result = installMirror(
    '/cfg',
    'missing',
    'missing',
    { theme: 'dark' },
    { name: 'srv', transport: 'stdio' },
  );
  return !result.ok && result.reason === 'missing_command';
};

export const mcpIntegrationRulesHold = () => {
  if (!scenario.startsWith('skills_') && !scenario.startsWith('wiring_')) return true;
  if (scenario === 'skills_with_cwd') {
    const dirs = skillDirsMirror({
      cwd: '/workspace',
      env: { HOME: '/home/user', XDG_CONFIG_HOME: '/xdg' },
    });
    return (
      dirs.length === 4 &&
      at(dirs, 0) === '/workspace/.opencode/skills' &&
      at(dirs, 1) === '/workspace/.agents/skills' &&
      at(dirs, 2) === '/xdg/opencode/skills' &&
      at(dirs, 3) === '/home/user/.agents/skills'
    );
  }
  if (scenario === 'skills_no_cwd') {
    const dirs = skillDirsMirror({ env: { HOME: '/home/user' } });
    return (
      dirs.length === 2 &&
      at(dirs, 0) === '/home/user/.config/opencode/skills' &&
      at(dirs, 1) === '/home/user/.agents/skills'
    );
  }
  if (scenario === 'skills_xdg_fallback_userprofile') {
    const dirs = skillDirsMirror({
      env: { USERPROFILE: '/home/up', XDG_CONFIG_HOME: '/xdg' },
    });
    return (
      dirs.length === 2 && at(dirs, 0) === '/xdg/opencode/skills' && at(dirs, 1) === '/home/up/.agents/skills'
    );
  }
  if (scenario === 'wiring_omits_undefined') {
    const wiring = integrationWiringMirror({});
    return !('cwd' in wiring.listArgs) && !('env' in wiring.listArgs) && wiring.installArgs === undefined;
  }
  const wiring = integrationWiringMirror({
    cwd: '/workspace',
    env: { A: '1' },
    server: { name: 'srv', transport: 'stdio', command: 'node' },
  });
  const listEnv = isRecord(wiring.listArgs['env']) ? wiring.listArgs['env'] : {};
  const installEnv = isRecord(wiring.installArgs?.['env']) ? wiring.installArgs['env'] : {};
  return (
    wiring.listArgs['cwd'] === '/workspace' &&
    listEnv['A'] === '1' &&
    wiring.installArgs !== undefined &&
    !('cwd' in wiring.installArgs) &&
    installEnv['A'] === '1'
  );
};
